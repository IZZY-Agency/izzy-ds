package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtLabeledExpression
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtParenthesizedExpression
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtReturnExpression
import org.jetbrains.kotlin.psi.KtSafeQualifiedExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtTypeAlias
import org.jetbrains.kotlin.psi.KtValueArgument
import org.jetbrains.kotlin.psi.KtValueArgumentList
import org.jetbrains.kotlin.psi.KtWhenExpression

/**
 * What a receiver or qualifier path is, as Kotlin reads it without types:
 * - [Value]: a runtime value, whose members and extensions are called (`state.transition`, `this.x`, `f().y`);
 * - [Static]: a package, type or object path, [name] as the file's imports resolve its first segment. [exact] when
 *   that name is fully qualified (through an import, or written with its package), so it is compared in full; a bare
 *   type such as `Arrangement` is compared as written. [isPackage] when every segment is lower-case and a package is
 *   in evidence: the path starts with the file's package or an import's, or an upper-case name follows it (`a.b.Text`).
 *   Capitalisation alone is no proof, and a `?.` chain is never a package; [own] when its first name is a class or an
 *   object of the file, which is no library's;
 * - [Unknown]: a static path longer than any name the rules match ([MAX_NAME_SEGMENTS]).
 */
internal sealed interface Path {
    data object Value : Path
    data object Unknown : Path
    data class Static(val name: String, val exact: Boolean, val isPackage: Boolean, val own: Boolean = false) : Path {
        /** True when this path is `<pkg>.<path>`: in full when [exact], else as [path] is written. */
        fun names(pkg: String, path: String): Boolean = !own && if (exact) name == "$pkg.$path" else name == path

        /** True when this path is `<pkg>.<path>` or a member path under it. */
        fun startsWith(pkg: String, path: String): Boolean {
            if (own) return false
            val full = if (exact) "$pkg.$path" else path
            return name == full || name.startsWith("$full.")
        }
    }
}

/**
 * A call's callee as Kotlin resolves it: [name] is fully qualified when [exact] (an import, a package qualifier),
 * else the simple name as written. [receiver] is the call's receiver path, null for a bare call. [own] holds the file's
 * functions, classes or aliases a bare call names (overloads): with one, it is not judged as a library's call. [library]
 * is what the call is when none of them takes it, where a type the file does not state decides that.
 */
internal data class Callee(
    val name: String,
    val exact: Boolean,
    val receiver: Path?,
    val own: List<KtNamedDeclaration> = emptyList(),
    val library: Callee? = null,
) {
    val simpleName: String get() = name.substringAfterLast('.')

    /** True when this is `<pkg>.<function>`: in full when [exact], else by its simple name. */
    fun names(pkg: String, function: String): Boolean =
        own.isEmpty() && if (exact) name == "$pkg.$function" else name == function

    /** True when this is [member] of `<pkg>.<owner>`: imported directly, or called on that owner. */
    fun isMemberOf(pkg: String, owner: String, member: String): Boolean =
        if (exact && receiver !is Path.Static) {
            name == "$pkg.$owner.$member"
        } else {
            simpleName == member && (receiver as? Path.Static)?.names(pkg, owner) == true
        }

    /** True when this is the top-level [declaration], as (package, name): bare, imported or written with its package. */
    fun isTopLevel(declaration: Pair<String, String>): Boolean =
        (receiver == null || (receiver is Path.Static && receiver.isPackage)) && names(declaration.first, declaration.second)

    /** True when this is not the file's own, nor an import or qualifier from a package other than one under [prefix]. */
    fun isUnder(prefix: String): Boolean = own.isEmpty() && (!exact || name.startsWith(prefix))
}

/**
 * The file's name resolution, from syntax alone, shared by the analyzers so that every name is read the way Kotlin
 * reads it:
 * 1. a qualified callee or owner is classified by its qualifier and selector; the imports apply to the qualifier's
 *    first segment, and to the selector only when the qualifier is not a package (an extension on a value or object);
 * 2. a bare name is resolved through the explicit imports, aliases included; an import of a foreign declaration
 *    rules the Compose meaning out;
 * 3. a local declaration or a member that is visible where the name stands ([Scopes]) wins over both, and a declaration of
 *    the file's top level over what no explicit import names;
 * 4. a receiver path rooted in a binding, `it`, `this` or any non-name expression is a value, not a package; so is a
 *    lower-case path with no package in evidence (see [Path.Static]).
 * Bindings are indexed once per file; a lookup compares text ranges, so nothing walks the tree again.
 */
internal class Names(private val file: KtFile) {
    /** Explicit, non-star imports by the name they bring into the file (the alias, if any) → their full name. */
    val imports: Map<String, String> = file.importDirectives
        .filter { !it.isAllUnder && it.importedFqName != null }
        .associate { (it.aliasName ?: it.importedFqName!!.shortName().asString()) to it.importedFqName!!.asString() }

    private val starImports: Set<String> =
        file.importDirectives.filter { it.isAllUnder }.mapNotNullTo(HashSet()) { it.importedFqName?.asString() }

    /** Every declaration of the file, and where each can be named. */
    val scopes = Scopes(file)

    /** The file's own top-level declarations and their members by full name, for an import that names one. */
    private val ownByFullName: Map<String, List<KtNamedDeclaration>> by lazy {
        val pkg = file.packageFqName.asString()
        val found = HashMap<String, MutableList<KtNamedDeclaration>>()
        val pending = file.declarations.filterIsInstance<KtNamedDeclaration>().mapTo(ArrayList()) { it to pkg }
        while (pending.isNotEmpty()) {
            val (declaration, owner) = pending.removeAt(pending.lastIndex)
            val name = (if (owner.isEmpty()) "" else "$owner.") + (declaration.name ?: continue)
            found.getOrPut(name) { mutableListOf() } += declaration
            (declaration as? KtClassOrObject)?.declarations?.filterIsInstance<KtNamedDeclaration>()?.mapTo(pending) { it to name }
        }
        found
    }

    /**
     * What the file declares that the bare [name] can be at [at], among what [accepts] takes: the innermost local or member
     * that is visible there; else a constructor's parameter that a supertype can have made a member of; else, when an
     * explicit import has the name, the declaration of the file that it names, if it is one; else the top-level ones.
     * Empty for what a supertype, a lambda's receiver or another file gives.
     */
    private fun visible(name: String, at: PsiElement, accepts: (KtNamedDeclaration) -> Boolean): List<KtNamedDeclaration> =
        scopes.inner(name, at, accepts)?.declarations ?: visibleOutside(name, at, accepts)

    /** [visible], for a name that no local and no member has at [at]. */
    private fun visibleOutside(name: String, at: PsiElement, accepts: (KtNamedDeclaration) -> Boolean): List<KtNamedDeclaration> =
        scopes.handedOver(name, at).filter(accepts).ifEmpty {
            val imported = imports[name]
            (if (imported != null) ownByFullName[imported].orEmpty() else scopes.topLevel(name)).filter(accepts)
        }

    /**
     * The declarations that a value or a qualifier named [name] can be at [at]. Where the file does not settle that (a name
     * nothing visible explains and no import has, or a member where another receiver can have the name,
     * [Scopes.Inner.isCertain]), every property of the name in the file counts, and all must hold what is asked of it.
     */
    fun declared(name: String, at: PsiElement): List<KtNamedDeclaration> {
        val read = readOf(name, at)
        return if (read.isCertain) read.nearest else memberValues(name).ifEmpty { read.nearest }
    }

    /** [declared], but a member that is visible is taken for the one read, whatever receiver is nearer. */
    private fun nearest(name: String, at: PsiElement): List<KtNamedDeclaration> = readOf(name, at).nearest

    /** What is visible under a name; not [isCertain] where a receiver or a supertype can have it before that. */
    private class Read(val nearest: List<KtNamedDeclaration>, val isCertain: Boolean)

    private val reads = HashMap<PsiElement, Read>()

    /** Looked up once however many rules' questions come to it: [at] itself is the name. */
    private fun readOf(name: String, at: PsiElement): Read =
        if (at is KtNameReferenceExpression) reads.getOrPut(at) { read(name, at) } else read(name, at)

    private fun read(name: String, at: PsiElement): Read {
        val inner = scopes.inner(name, at, Scopes::isRead)
        if (inner != null) return Read(inner.declarations, inner.isCertain || inner.declarations.none(Scopes::isVariable))
        val found = visibleOutside(name, at, Scopes::isRead).ifEmpty { if (name in imports) emptyList() else memberValues(name) }
        return Read(found, scopes.handedOver(name, at).isEmpty())
    }

    /** Every property of a class or object of the file named [name]. */
    fun memberValues(name: String): List<KtNamedDeclaration> =
        if (name !in scopes.members) emptyList() else memberValues.getOrPut(name) { scopes.members(name).filter(Scopes::isVariable) }

    private val memberValues = HashMap<String, List<KtNamedDeclaration>>()
    private val variables = HashMap<PsiElement, List<KtNamedDeclaration>>()

    /** True when the first name of the path [value] is a declaration of the file. */
    fun isOwn(value: KtExpression?): Boolean {
        var root = value
        while (root is KtQualifiedExpression) root = root.receiverExpression
        return root is KtNameReferenceExpression && visible(root.getReferencedName(), root, Scopes::isRead).isNotEmpty()
    }

    /** True when [call], a bare one or one on `this`, calls a declaration of the file. */
    fun isOwnCall(call: KtCallExpression): Boolean = callee(call).let { if (it == null) !isMemberCall(call) else it.own.isNotEmpty() }

    /** A name as a `typealias` leads to it, [exact] when that is fully qualified. */
    private class Aliased(val name: String, val exact: Boolean)

    private val hasAliases: Boolean by lazy { scopes.all.any { it is KtTypeAlias } }

    /** What [found], one `typealias` of the file, names in the end, through other ones; null for a type of the file and a cycle. */
    private fun aliased(found: List<KtNamedDeclaration>): Aliased? {
        var alias = found.singleOrNull() as? KtTypeAlias ?: return null
        val seen = HashSet<KtTypeAlias>()
        while (seen.add(alias)) {
            val written = dottedTypeName(alias.getTypeReference()) ?: return null
            val first = written.substringBefore('.')
            val own = types(first, alias)
            if (own.isNotEmpty()) {
                alias = own.singleOrNull()?.takeIf { first == written } as? KtTypeAlias ?: return null
                continue
            }
            val imported = imports[first]
            return if (imported != null) Aliased(imported + written.removePrefix(first), true)
            else Aliased(written, exact = first != written && first.first().isLowerCase())
        }
        return null
    }

    /** [value]'s dotted name with an alias of the file at its start replaced by what it names; null when it starts with none. */
    fun unaliased(value: KtExpression?): String? {
        if (!hasAliases) return null
        val written = qualifiedName(value) ?: return null
        var root = value
        while (root is KtQualifiedExpression) root = root.receiverExpression
        val name = (root as? KtNameReferenceExpression)?.getReferencedName() ?: return null
        return aliased(visible(name, root, Scopes::isRead))?.let { it.name + written.removePrefix(name) }
    }

    /** The members that `this.<name>` can read at [at]: the class's own where `this` is certain, else as [declared]. */
    fun declaredMember(name: String, at: PsiElement): List<KtNamedDeclaration> =
        scopes.ofThis(name, at, Scopes::isRead).ifEmpty { memberValues(name) }.ifEmpty { scopes.handedOver(name, at) }

    /** The classes, aliases and type parameters of the file that a type written [name] can be at [at]. */
    fun types(name: String, at: PsiElement): List<KtNamedDeclaration> = visible(name, at, Scopes::isType)

    /**
     * The declarations of the file that [call] can call: what a bare call names ([Callee.own]), else every extension that is
     * visible and every member that takes the call, since the file does not say what its receiver is. A bare call has one
     * too, a supertype's or a lambda's, unless an import has the name.
     */
    fun rivals(call: KtCallExpression): List<KtNamedDeclaration> {
        val name = calleeName(call) ?: return emptyList()
        if (!isMemberCall(call)) {
            val own = visible(name, call) { scopes.canBe(it, call) }
            if (own.isNotEmpty()) return own
        }
        val extensions = scopes.around(name, call) { it is KtNamedFunction && it.receiverTypeReference != null && takes(it.valueParameters, call) }
        if (!isMemberCall(call) && name in imports) return extensions
        return extensions + scopes.members(name).filter {
            it !in extensions && (it is KtClassOrObject || (it is KtNamedFunction && takes(it.valueParameters, call)))
        }
    }

    /**
     * True when a name, as the imports resolve it, is proven to be `<pkg>.<simple>`: imported (an alias too) or written
     * with its package; bare only under a star import of the package. A bare name without either is the project's own. The
     * caller has asked whether the file declares it, which Kotlin would read before a star import.
     */
    fun isImported(name: String, exact: Boolean, pkg: String, simple: String): Boolean =
        if (exact) name == "$pkg.$simple" else name == simple && pkg in starImports

    /** [isImported] for a top-level function or a constructor. */
    fun isImported(callee: Callee, pkg: String, simple: String): Boolean =
        callee.isTopLevel(pkg to simple) && isImported(callee.name, callee.exact, pkg, simple)

    /** [isImported] for a value or a qualifier. */
    fun isImported(path: Path.Static, pkg: String, simple: String): Boolean =
        !path.own && isImported(path.name, path.exact, pkg, simple)

    /**
     * The packages the file gives evidence of: its own, each explicit import's, and each star import's. A lower-case
     * path that starts with one of them is a package path.
     */
    private val knownPackages: List<List<String>> = buildList {
        add(file.packageFqName.pathSegments().map { it.asString() })
        file.importDirectives.forEach { directive ->
            val name = directive.importedFqName ?: return@forEach
            add((if (directive.isAllUnder) name else name.parent()).pathSegments().map { it.asString() })
        }
    }.filter { it.isNotEmpty() }.distinct()

    /** The parameter, property or destructured value that [name] is at [at], or null. */
    fun binding(name: String, at: PsiElement): KtNamedDeclaration? =
        (if (at is KtNameReferenceExpression) variables.getOrPut(at) { visible(name, at, Scopes::isVariable) }
        else visible(name, at, Scopes::isVariable)).firstOrNull()

    /**
     * The property a qualified read names, walked from the same-file classes or objects [owners] through nested
     * classes and objects (`Outer.Inner.gap`); a class's companion members are its own (`Theme.edge`). Null when no
     * segment is a property of the owner it is read on.
     */
    fun memberRead(owners: List<KtNamedDeclaration>, segments: List<String>): List<KtProperty>? {
        var current: List<KtClassOrObject> = owners.filterIsInstance<KtClassOrObject>()
        for (segment in segments) {
            val scopes = current.flatMap { owner -> listOf(owner) + owner.companionObjects }
            val properties = scopes.flatMap { memberIndex(it)[segment].orEmpty() }.filterIsInstance<KtProperty>()
            if (properties.isNotEmpty()) return properties
            current = scopes.flatMap { memberIndex(it)[segment].orEmpty() }.filterIsInstance<KtClassOrObject>()
            if (current.isEmpty()) return null
        }
        return null
    }

    private val memberIndexes = HashMap<KtClassOrObject, Map<String, List<KtNamedDeclaration>>>()

    /** [owner]'s own properties, classes and objects by name, indexed once per class. */
    private fun memberIndex(owner: KtClassOrObject): Map<String, List<KtNamedDeclaration>> =
        memberIndexes.getOrPut(owner) {
            owner.declarations.filter { it is KtProperty || it is KtClassOrObject }
                .filterIsInstance<KtNamedDeclaration>()
                .filter { it.name != null }
                .groupBy { it.name!! }
        }

    /**
     * The same-file properties [read] names: `percent` (the one in scope, else an inherited one), `this.percent`, or a
     * class's or object's (`Theme.percent`). Empty when the file does not declare what it reads.
     */
    fun propertiesOf(read: KtExpression): List<KtProperty> {
        val segments = ArrayList<String>()
        var root = read
        while (root is KtQualifiedExpression) {
            segments.add((root.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() ?: return emptyList())
            root = root.receiverExpression
        }
        if (root is KtNameReferenceExpression) segments.add(root.getReferencedName())
        else if (root !is KtThisExpression) return emptyList()
        segments.reverse()
        val name = segments.firstOrNull() ?: return emptyList()
        val found = when {
            root !is KtThisExpression -> nearest(name, read)
            else -> scopes.inner(name, read) { Scopes.isMember(it) && Scopes.isRead(it) }?.declarations ?: memberValues(name)
        }
        if (segments.size == 1) return found.filterIsInstance<KtProperty>()
        if (found.any { it !is KtClassOrObject }) return emptyList()
        return memberRead(found, segments.drop(1)).orEmpty()
    }

    /**
     * What [expression], a receiver or qualifier, is; walked iteratively, through `.` and `?.`. [upperSelector] is
     * true when the receiver is followed by an upper-case name (the call `a.b.Text(…)`), which a qualified name has.
     */
    fun path(expression: KtExpression?, upperSelector: Boolean = false): Path {
        val segments = ArrayList<String>()
        var current = expression
        var safe = false
        while (current is KtQualifiedExpression) {
            if (current is KtSafeQualifiedExpression) safe = true
            val selector = current.selectorExpression as? KtNameReferenceExpression ?: return Path.Value
            if (segments.size < MAX_NAME_SEGMENTS) segments.add(selector.getReferencedName())
            current = current.receiverExpression
        }
        val root = current as? KtNameReferenceExpression ?: return Path.Value
        val rootName = root.getReferencedName()
        val own = visible(rootName, root, Scopes::isRead)
        if (own.any(Scopes::isVariable)) return Path.Value
        val imported = imports[rootName]
        if (imported == null && rootName == IMPLICIT_LAMBDA_PARAMETER) return Path.Value
        if (segments.size >= MAX_NAME_SEGMENTS) return Path.Unknown
        segments.add(rootName)
        segments.reverse()
        aliased(own)?.let { return Path.Static((listOf(it.name) + segments.drop(1)).joinToString("."), it.exact, isPackage = false) }
        if (own.isNotEmpty()) return Path.Static(segments.joinToString("."), exact = false, isPackage = false, own = true)
        if (imported != null) {
            return Path.Static((listOf(imported) + segments.drop(1)).joinToString("."), exact = true, isPackage = false)
        }
        val written = segments.joinToString(".")
        val lowerRoot = rootName.firstOrNull()?.isLowerCase() == true
        return when {
            !lowerRoot -> Path.Static(written, exact = false, isPackage = false)
            segments.any { it.firstOrNull()?.isUpperCase() == true } -> Path.Static(written, exact = true, isPackage = false)
            segments.size > 1 && !safe && (upperSelector || isKnownPackage(segments)) ->
                Path.Static(written, exact = true, isPackage = true)
            else -> Path.Value // a lower-case name declared elsewhere, or a safe chain: a value
        }
    }

    /** True when [segments] start with a package the file names ([knownPackages]). */
    private fun isKnownPackage(segments: List<String>): Boolean =
        knownPackages.any { it.size <= segments.size && segments.subList(0, it.size) == it }

    /**
     * [call]'s callee, or null when it is not a name or it invokes a same-file binding (`Text: (String) -> Unit`). A local or
     * a member that cannot take the call ([Scopes.canBe]) is passed over, as Kotlin does. A value that is one of the file's
     * functions or a library's, as a type decides, is read as the library's ([Callee.library]).
     */
    fun callee(call: KtCallExpression): Callee? {
        // A null is an answer too, which `getOrPut` would look up again.
        if (call !in callees) callees[call] = resolve(call)
        return callees[call]
    }

    /** The member functions named [name] that are no extensions. */
    private fun memberFunctions(name: String): List<KtNamedFunction> =
        if (name !in scopes.members) emptyList() else memberFunctions.getOrPut(name) {
            scopes.members(name).filterIsInstance<KtNamedFunction>().filter { it.receiverTypeReference == null }
        }

    private val memberFunctions = HashMap<String, List<KtNamedFunction>>()
    private val callees = HashMap<KtCallExpression, Callee?>()

    private fun resolve(call: KtCallExpression): Callee? {
        val name = calleeName(call) ?: return null
        if (!isMemberCall(call)) {
            val library = imports[name]?.let { Callee(it, true, null) } ?: Callee(name, false, null)
            val inner = scopes.inner(name, call) { scopes.canBe(it, call) }
            val own = inner?.declarations ?: visibleOutside(name, call) { scopes.canBe(it, call) }
            if (own.any(Scopes::isVariable)) return null
            // In a lambda the receiver's member of the name comes first, and any class of the file can be the receiver.
            val members = memberFunctions(name)
            val isSettled = members.isEmpty() || (if (inner != null) inner.isCertain else !scopes.hasUnknownReceiver(call))
            val found = if (isSettled) own else (own + members.filter { takes(it.valueParameters, call) }).distinct()
            if (found.isEmpty()) return library
            aliased(found)?.takeIf { !it.exact || LIBRARIES.any(it.name::startsWith) }?.let { return Callee(it.name, it.exact, null) }
            return Callee(name, false, null, found, library.takeIf { own.none { scopes.isCertainFor(it, call) } })
        }
        val written = (call.parent as KtQualifiedExpression).receiverExpression
        if (written is KtThisExpression && written.getLabelName() == null) {
            val own = scopes.ofThis(name, call) { it is KtNamedFunction && scopes.canBe(it, call) }
            if (own.isNotEmpty()) return Callee(name, false, Path.Value, own)
        }
        val receiver = path(written, name.first().isUpperCase())
        if (receiver is Path.Static && receiver.isPackage) return Callee("${receiver.name}.$name", true, receiver)
        return imports[name]?.let { Callee(it, true, receiver) } ?: Callee(name, false, receiver)
    }

    /** True when [call] is one of [SHAPE_CONSTRUCTORS], under its own name or an import alias. */
    fun isShapeConstructor(call: KtCallExpression): Boolean {
        val callee = callee(call) ?: return false
        return callee.simpleName in SHAPE_CONSTRUCTORS && callee.isTopLevel(SHAPE_PACKAGE to callee.simpleName)
    }

    /**
     * The target value of a Compose `animate*AsState(…)` call (`targetValue =` or the first positional argument),
     * bare, under an import alias or fully qualified.
     */
    fun animationTarget(call: KtCallExpression?): KtExpression? {
        val callee = call?.let(::callee)?.let { it.library ?: it } ?: return null
        if (!ANIMATE_AS_STATE.matches(callee.simpleName) || !callee.isUnder("$ANIMATION_PACKAGE.")) return null
        val arguments = call.valueArguments
        val argument = arguments.firstOrNull { it.getArgumentName()?.asName?.asString() == TARGET_VALUE }
            ?: arguments.firstOrNull()?.takeIf { it.getArgumentName() == null }
        return argument?.getArgumentExpression()
    }

    /** What a `val` holds: its delegate's state, its expression-bodied getter or its initializer. */
    fun contentOf(property: KtProperty): KtExpression? =
        if (property.hasDelegate()) stateContent(callOf(unwrap(property.delegateExpression)))
        else property.getter?.bodyExpression ?: property.initializer

    /**
     * What [value] is one of, when it only picks or names a value: a branch, `?:`, a block, a remembering call, or the
     * same-file `val`s it reads. Null when it is none of these; a null in the list is a part the file does not show.
     */
    fun choices(value: KtExpression?): List<KtExpression?>? = when (value) {
        is KtIfExpression -> listOf(value.then, value.`else`)
        is KtWhenExpression -> value.entries.map { it.expression }
        is KtBlockExpression -> listOf(value.statements.lastOrNull())
        is KtBinaryExpression -> listOf(value.left, value.right).takeIf { value.operationToken == KtTokens.ELVIS }
        is KtNameReferenceExpression, is KtQualifiedExpression ->
            if (callOf(value) != null) rememberedResult(callOf(value))?.let(::listOf)
            else propertiesOf(value).ifEmpty { null }?.map { property -> contentOf(property).takeIf { !property.isVar } }
        is KtCallExpression -> rememberedResult(value)?.let(::listOf)
        else -> null
    }

    /** What the state [call] makes holds, when the call shows it: an animation's target or a remembered result. */
    fun stateContent(call: KtCallExpression?): KtExpression? = animationTarget(call) ?: rememberedResult(call)

    /**
     * True when [call] is Compose's `remember` or `derivedStateOf` (bare, aliased or fully qualified, not on a value):
     * its value is its calculation's result ([rememberedResult]).
     */
    fun isRemembering(call: KtCallExpression?): Boolean {
        val callee = call?.let(::callee)?.let { it.library ?: it } ?: return false
        val receiver = callee.receiver
        if (receiver != null && !(receiver is Path.Static && receiver.isPackage)) return false
        return REMEMBERING_CALLS.any { callee.names(COMPOSE_RUNTIME, it) }
    }

    /**
     * The last expression of a remembering [call]'s calculation: the argument named `calculation`, else the trailing
     * lambda, else the last positional lambda. Null when [call] is not remembering or its calculation cannot be read
     * (a function value, an empty lambda, one that [returnsEarly]): the value is then opaque. Shared by `DsTokenUse` and `DsRawValue`.
     */
    fun rememberedResult(call: KtCallExpression?): KtExpression? {
        if (call == null || !isRemembering(call)) return null
        val arguments = call.valueArguments
        val named = arguments.firstOrNull { it.getArgumentName()?.asName?.asString() == CALCULATION_PARAMETER }
        val lambda = if (named != null) {
            lambdaIn(named.getArgumentExpression())
        } else {
            call.lambdaArguments.lastOrNull()?.getLambdaExpression()
                ?: arguments.lastOrNull { it.getArgumentName() == null && lambdaIn(it.getArgumentExpression()) != null }
                    ?.let { lambdaIn(it.getArgumentExpression()) }
        }
        return lambda?.let(::onlyResult)
    }

    /** The last expression of [lambda], when that is the only value it can give; null when it [returnsEarly]. */
    fun onlyResult(lambda: KtLambdaExpression): KtExpression? =
        if (returnsEarly(lambda)) null else lambda.bodyExpression?.statements?.lastOrNull()

    /** True when a labelled return (`return@with 24.toDp()`) gives [lambda] another value than its last expression. */
    private fun returnsEarly(lambda: KtLambdaExpression): Boolean = lambda in earlyReturns

    private val earlyReturns: Set<KtLambdaExpression> by lazy {
        val found = HashSet<KtLambdaExpression>()
        forEachCodeElement(file) { element ->
            val label = (element as? KtReturnExpression)?.getLabelName() ?: return@forEachCodeElement
            generateSequence(element.parent) { it.parent }.filterIsInstance<KtLambdaExpression>()
                .firstOrNull { label in labelsOf(it) }?.let(found::add)
        }
        found
    }

    /** The labels a lambda answers to: its own (`here@{ … }`) and the name of the function it is passed to. */
    fun labelsOf(lambda: KtLambdaExpression): Set<String> = buildSet {
        wrappers(lambda).forEach { (it as? KtLabeledExpression)?.getLabelName()?.let(::add) }
        calleeName(ownerOf(lambda))?.let(::add)
    }

    /** The call [lambda] is passed to, in parentheses or under a label too. */
    fun ownerOf(lambda: KtLambdaExpression): KtCallExpression? {
        val argument = wrappers(lambda).last().parent as? KtValueArgument ?: return null
        val owner = argument.parent
        return (if (owner is KtValueArgumentList) owner.parent else owner) as? KtCallExpression
    }

    private fun wrappers(lambda: KtLambdaExpression): Sequence<PsiElement> = generateSequence<PsiElement>(lambda) { inner ->
        inner.parent.takeIf { it is KtParenthesizedExpression || it is KtLabeledExpression }
    }

    private fun lambdaIn(expression: KtExpression?): KtLambdaExpression? {
        var current = expression
        while (current is KtParenthesizedExpression) current = current.expression
        return current as? KtLambdaExpression
    }

    /** True when the nearest enclosing function or property of [element] is an extension: `this` is its receiver. */
    fun isInExtension(element: PsiElement): Boolean {
        val owner = generateSequence(element.parent) { it.parent }
            .firstOrNull { it is KtNamedFunction || (it is KtProperty && !it.isLocal) || it is KtClassOrObject }
        return (owner as? KtCallableDeclaration)?.receiverTypeReference != null
    }

    /** True for a read on a generated token's owner (`DsBorder.width.value`), as the imports resolve it. */
    fun looksLikeToken(value: KtExpression): Boolean {
        val segments = qualifiedName(value)?.split('.') ?: return false
        if (isOwn(value)) return false
        return (imports[segments.first()]?.split('.').orEmpty() + segments).any { TOKEN_OWNER.matches(it) }
    }

    /** The callee of the call [expression] is, bare or qualified (`a.b.f(…)`); null for anything else. */
    fun calleeOf(expression: KtExpression?): Callee? = callOf(expression)?.let(::callee)

    /**
     * True when [lambda] has no receiver of its own in [call]: it is one of [RECEIVERLESS_SCOPES]', Kotlin's, or the file's
     * own function of that name, whose parameter for it is written without a receiver (`() -> Unit`).
     */
    fun keepsReceiver(call: KtCallExpression?, lambda: KtLambdaExpression): Boolean {
        val callee = call?.let(::callee) ?: return false
        if (callee.own.isEmpty()) return isReceiverless(callee)
        if (callee.simpleName !in RECEIVERLESS_SCOPES || callee.library?.let(::isReceiverless) == false) return false
        return callee.own.all { it is KtNamedFunction && takesPlainly(it, call, lambda) }
    }

    private fun takesPlainly(function: KtNamedFunction, call: KtCallExpression, lambda: KtLambdaExpression): Boolean {
        val parameter = settings(call, function.valueParameters)?.entries
            ?.firstOrNull { (_, arguments) -> arguments.any { it?.textRange?.contains(lambda.textRange) == true } }?.key
        return functionType(parameter?.typeReference)?.let { it.receiverTypeReference == null } == true
    }

    /** The innermost lambda around [element] inside its declaration, with the call it is passed to. */
    fun enclosingLambdas(element: PsiElement): Sequence<Pair<KtLambdaExpression, KtCallExpression?>> =
        generateSequence(element.parent) { it.parent }
            .takeWhile { it !is KtFile && it !is KtClassOrObject && (it !is KtNamedDeclaration || it is KtProperty || it is KtFunctionLiteral) }
            .filterIsInstance<KtLambdaExpression>()
            .map { it to RawValueAnalyzer.lambdaOwner(it) }
}

/** The call [expression] is, bare or as the selector of a qualified expression (`a.b.f(…)`); null otherwise. */
internal fun callOf(expression: KtExpression?): KtCallExpression? =
    expression as? KtCallExpression ?: (expression as? KtDotQualifiedExpression)?.selectorExpression as? KtCallExpression

/** Where the calls that the rules know come from: an alias of anything else is as unknown as a class of the file. */
private val LIBRARIES = listOf("androidx.", "kotlin.")

/**
 * Calls whose lambda has no receiver of its own, so an implicit receiver from outside stays in scope inside it, as
 * Kotlin resolves it: `selection?.let { paneTitle = … }` inside `semantics { }` still sets the semantics property.
 * A lambda passed to any other call may bring its own receiver (`apply`, `with`, `run`, `buildString`), so the
 * outer one is not assumed past it.
 */
internal val RECEIVERLESS_SCOPES = setOf(
    "let", "also", "takeIf", "takeUnless", "repeat", "forEach", "forEachIndexed", "onEach", "map", "mapIndexed",
)

/** True when [callee] takes a [RECEIVERLESS_SCOPES] lambda: Kotlin's own, not a function of that name imported from elsewhere. */
internal fun isReceiverless(callee: Callee?): Boolean =
    callee != null && callee.simpleName in RECEIVERLESS_SCOPES && callee.isUnder("kotlin.")
