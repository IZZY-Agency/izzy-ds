package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCatchClause
import org.jetbrains.kotlin.psi.KtClass
import org.jetbrains.kotlin.psi.KtClassBody
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtConstructor
import org.jetbrains.kotlin.psi.KtDestructuringDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclarationEntry
import org.jetbrains.kotlin.psi.KtEnumEntry
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtForExpression
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtFunctionType
import org.jetbrains.kotlin.psi.KtLambdaArgument
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtNullableType
import org.jetbrains.kotlin.psi.KtObjectDeclaration
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtPrimaryConstructor
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtPropertyAccessor
import org.jetbrains.kotlin.psi.KtSecondaryConstructor
import org.jetbrains.kotlin.psi.KtStringTemplateExpression
import org.jetbrains.kotlin.psi.KtTypeAlias
import org.jetbrains.kotlin.psi.KtTypeParameter
import org.jetbrains.kotlin.psi.KtTypeReference
import org.jetbrains.kotlin.psi.KtUserType

/**
 * Where each declaration of [file] can be named without a qualifier, by the linked scopes of the Kotlin specification:
 * a parameter in its function, lambda or loop body; a constructor's plain parameter in the class's initializers; a local
 * after it to the end of its block; a member in its class, but not in a nested class, which has no instance of it; what an
 * object, a companion or a nested class is, in nested classes too; anything else at the top level.
 *
 * It says nothing about a name that comes from a supertype, the receiver of a lambda or another file: the caller holds
 * that for unknown. The file is indexed once, and a lookup is a binary search among the declarations of one name.
 */
internal class Scopes(private val file: KtFile) {
    /** [range] without its [holes]; of two scopes that begin together, the one of the higher [rank] is inside. */
    private class Scope(val declaration: KtNamedDeclaration, val range: IntRange, val rank: Int, val holes: List<IntRange>) {
        /** The nearest scope of the same name around this one. */
        var outer: Scope? = null

        fun holds(offset: Int): Boolean = offset in range && !contains(holes, offset)
    }

    private val byName: Map<String, List<KtNamedDeclaration>> by lazy {
        val found = HashMap<String, MutableList<KtNamedDeclaration>>()
        forEachCodeElement(file) { element ->
            // A constructor is a declaration under its class's name.
            if (element is KtNamedDeclaration && element !is KtConstructor<*>) element.name?.let { found.getOrPut(it) { mutableListOf() } += element }
        }
        found
    }

    private val scopes = HashMap<String, List<Scope>>()
    private val topLevels = HashMap<String, List<KtNamedDeclaration>>()
    private val members = HashMap<String, List<KtNamedDeclaration>>()
    private val barriers = HashMap<KtClassOrObject, List<IntRange>>()
    private val bodies = HashMap<KtClassOrObject, List<IntRange>>()

    /** Every named declaration of the file, whatever its scope. */
    val all: Sequence<KtNamedDeclaration> get() = byName.values.asSequence().flatten()

    fun named(name: String?): List<KtNamedDeclaration> = byName[name].orEmpty()

    /** The declarations of [name] at the file's top level. */
    fun topLevel(name: String): List<KtNamedDeclaration> = topLevels.getOrPut(name) { named(name).filter { it.parent is KtFile } }

    /** The members of any class or object of the file named [name], for a name that no scope explains. */
    fun members(name: String): List<KtNamedDeclaration> = members.getOrPut(name) { named(name).filter { isMember(it) } }

    /**
     * The local declarations and members named [name] that [at] sees first and that [accepts] takes: the innermost one, with
     * the others of its own scope (overloads). Empty when only the top level, an import or another file can have it.
     */
    fun inner(name: String, at: PsiElement, accepts: (KtNamedDeclaration) -> Boolean): List<KtNamedDeclaration> {
        if (scopesNamed(name).isEmpty()) return emptyList()
        val first = holding(name, at).firstOrNull { accepts(it.declaration) } ?: return emptyList()
        return generateSequence(first) { it.outer }.takeWhile { it.range == first.range && it.rank == first.rank }
            .map { it.declaration }.filter(accepts).toList()
    }

    /** Every declaration of [name] that [at] sees and [accepts] takes, the innermost first and the top level last. */
    fun around(name: String, at: PsiElement, accepts: (KtNamedDeclaration) -> Boolean): List<KtNamedDeclaration> =
        holding(name, at).map { it.declaration }.filter(accepts).toList() + topLevel(name).filter(accepts)

    private fun scopesNamed(name: String): List<Scope> = scopes.getOrPut(name) { scopesOf(name) }

    /** The scopes of [name] that hold [at], the innermost first. */
    private fun holding(name: String, at: PsiElement): Sequence<Scope> {
        val known = scopesNamed(name)
        val offset = at.textRange.startOffset
        val next = known.binarySearchBy(offset + 1) { it.range.first }
        return generateSequence(known.getOrNull(if (next < 0) -next - 2 else firstOf(known, next) - 1)) { it.outer }
            .filter { it.holds(offset) }
    }

    /** The first of the scopes that begin where [index]'s does. */
    private fun firstOf(known: List<Scope>, index: Int): Int {
        var first = index
        while (first > 0 && known[first - 1].range.first == known[index].range.first) first--
        return first
    }

    /** Scopes are nested or apart, so the ones around an offset are the last one that begins before it and those around that. */
    private fun scopesOf(name: String): List<Scope> {
        val sorted = named(name).mapNotNull(::scopeOf)
            .sortedWith(compareBy({ it.range.first }, { -it.range.last }, { it.rank }))
        val open = ArrayList<Scope>()
        for (scope in sorted) {
            while (open.isNotEmpty() && scope.range.first !in open.last().range) open.removeAt(open.lastIndex)
            scope.outer = open.lastOrNull()
            open.add(scope)
        }
        return sorted
    }

    private fun scopeOf(declaration: KtNamedDeclaration): Scope? {
        val parent = declaration.parent ?: return null
        return when {
            declaration is KtDestructuringDeclarationEntry -> destructured(declaration, parent)
            declaration is KtParameter -> parameterScope(declaration)
            declaration is KtTypeParameter -> parent.parent?.let { Scope(declaration, rangeOf(it), INSIDE, emptyList()) }
            parent is KtFile -> null
            parent is KtClassBody -> (parent.parent as? KtClassOrObject)?.let { memberScope(declaration, it) }
            // A local function or class can name itself; a local value is there only after its own initializer.
            else -> {
                val start = if (declaration is KtProperty) declaration.textRange.endOffset else declaration.textRange.startOffset
                Scope(declaration, start until parent.textRange.endOffset, if (declaration is KtProperty) INSIDE else AROUND, emptyList())
            }
        }
    }

    /** `val (a, b) = …`: the rest of the block; `{ (a, b) -> … }`: the lambda; `for ((a, b) in …)`: the loop's body. */
    private fun destructured(entry: KtDestructuringDeclarationEntry, declaration: PsiElement): Scope? {
        val holder = (declaration as? KtDestructuringDeclaration)?.parent ?: return null
        if (holder is KtParameter) return parameterRange(holder)?.let { Scope(entry, it, INSIDE, emptyList()) }
        return Scope(entry, declaration.textRange.endOffset until holder.textRange.endOffset, INSIDE, emptyList())
    }

    private fun parameterScope(parameter: KtParameter): Scope? {
        val owner = (parameter.parent?.parent as? KtPrimaryConstructor)?.parent as? KtClassOrObject
            ?: return parameterRange(parameter)?.let { Scope(parameter, it, INSIDE, emptyList()) }
        if (parameter.hasValOrVar()) return Scope(parameter, rangeOf(owner), MEMBER, barriersOf(owner))
        return Scope(parameter, rangeOf(owner), INSIDE, bodiesOf(owner))
    }

    private fun parameterRange(parameter: KtParameter): IntRange? {
        val owner = generateSequence(parameter.parent) { it.parent }.firstOrNull {
            it is KtForExpression || it is KtNamedFunction || it is KtFunctionLiteral || it is KtPropertyAccessor || it is KtFunctionType ||
                it is KtSecondaryConstructor || it is KtCatchClause || it is KtClassOrObject || it is KtProperty || it is KtFile
        }
        return if (owner is KtForExpression) owner.body?.let(::rangeOf) else owner?.let(::rangeOf)
    }

    private fun memberScope(declaration: KtNamedDeclaration, owner: KtClassOrObject): Scope {
        // A companion object's members are named throughout its class.
        if (owner is KtObjectDeclaration && owner.isCompanion()) {
            val named = (owner.parent as? KtClassBody)?.parent ?: owner
            return Scope(declaration, rangeOf(named), AROUND, emptyList())
        }
        if (owner is KtObjectDeclaration || isStatic(declaration)) return Scope(declaration, rangeOf(owner), MEMBER, emptyList())
        // The header (a supertype's arguments, a parameter's default) has no instance yet.
        val header = owner.textRange.startOffset until (owner.body ?: owner).textRange.startOffset
        return Scope(declaration, rangeOf(owner), MEMBER, listOf(header) + barriersOf(owner))
    }

    private fun isStatic(declaration: KtNamedDeclaration): Boolean =
        declaration is KtTypeAlias || (declaration is KtClassOrObject && !(declaration is KtClass && declaration.isInner()))

    /** The nested classes and objects of [owner] in which no instance of it is at hand, inner classes' own included. */
    private fun barriersOf(owner: KtClassOrObject): List<IntRange> = barriers.getOrPut(owner) {
        val found = ArrayList<IntRange>()
        val pending = arrayListOf(owner)
        while (pending.isNotEmpty()) {
            for (nested in pending.removeAt(pending.lastIndex).declarations.filterIsInstance<KtClassOrObject>()) {
                if (nested is KtEnumEntry || extends(nested, owner)) continue
                if (isStatic(nested)) found.add(rangeOf(nested)) else pending.add(nested)
            }
        }
        found.sortedBy { it.first }
    }

    /**
     * What of [owner] runs later than its construction, where a plain constructor parameter is gone. A class with a supertype
     * can have handed it over, and inherits a member of the name then: the parameter stands for that one.
     */
    private fun bodiesOf(owner: KtClassOrObject): List<IntRange> = bodies.getOrPut(owner) {
        if (owner.superTypeListEntries.isNotEmpty()) emptyList() else owner.declarations.flatMap { member ->
            if (member is KtProperty) listOfNotNull(member.getter, member.setter)
            else listOfNotNull(member.takeIf { it is KtNamedFunction || it is KtSecondaryConstructor || it is KtClassOrObject })
        }.map(::rangeOf).sortedBy { it.first }
    }

    /** True when the file gives a type of another file, a `String` too, an `invoke`. */
    private val givesInvoke: Boolean by lazy { named(INVOKE).any { it is KtNamedFunction && it.receiverTypeReference != null } }

    /** True when [declaration] can be what the bare [call] of its name calls, as far as the file writes it. */
    fun canBe(declaration: KtNamedDeclaration, call: KtCallExpression): Boolean =
        isCallableBy(declaration, call) || (isVariable(declaration) && givesInvoke)

    private fun extends(owner: KtClassOrObject, base: KtClassOrObject): Boolean =
        owner.superTypeListEntries.any { simpleTypeName(it.typeReference) == base.name }

    companion object {
        private const val AROUND = 0
        private const val MEMBER = 1
        private const val INSIDE = 2

        fun isMember(declaration: KtNamedDeclaration): Boolean =
            declaration.parent is KtClassBody || (declaration is KtParameter && declaration.hasValOrVar())

        fun isVariable(declaration: KtNamedDeclaration): Boolean =
            declaration is KtParameter || declaration is KtProperty || declaration is KtDestructuringDeclarationEntry

        fun isType(declaration: KtNamedDeclaration): Boolean =
            declaration is KtClassOrObject || declaration is KtTypeAlias || declaration is KtTypeParameter

        /** What a name can be where a value or a qualifier stands: no function is read. */
        fun isRead(declaration: KtNamedDeclaration): Boolean =
            isVariable(declaration) || declaration is KtClassOrObject || declaration is KtTypeAlias

        private fun rangeOf(element: PsiElement): IntRange = element.textRange.let { it.startOffset until it.endOffset }

        /** True when one of [ranges], in order and apart, contains [offset]. */
        private fun contains(ranges: List<IntRange>, offset: Int): Boolean {
            val index = ranges.binarySearchBy(offset) { it.first }
            return index >= 0 || ranges.getOrNull(-index - 2)?.contains(offset) == true
        }
    }
}

private fun isCallableBy(declaration: KtNamedDeclaration, call: KtCallExpression): Boolean = when (declaration) {
    is KtNamedFunction -> declaration.receiverTypeReference == null && takes(declaration.valueParameters, call)
    is KtEnumEntry -> false
    is KtClass -> {
        val constructors = listOfNotNull(declaration.primaryConstructor?.valueParameters) +
            declaration.secondaryConstructors.map { it.valueParameters }
        declaration.isInterface() || constructors.ifEmpty { listOf(emptyList()) }.any { takes(it, call) }
    }
    is KtObjectDeclaration -> declaration.declarations.any { it is KtNamedFunction && it.name == INVOKE }
    is KtTypeAlias -> true
    is KtParameter -> canBeCalled(declaration.typeReference, declaration.defaultValue)
    is KtProperty -> canBeCalled(declaration.typeReference, declaration.initializer)
    is KtDestructuringDeclarationEntry -> canBeCalled(declaration.typeReference, null)
    else -> false
}

/** False for a value the file writes as one of Kotlin's [BASIC_TYPES] or as a literal: it has no `invoke`. */
private fun canBeCalled(type: KtTypeReference?, value: KtExpression?): Boolean =
    if (type != null) simpleTypeName(type) !in BASIC_TYPES
    else unwrap(value).let { it !is KtStringTemplateExpression && it !is KtConstantExpression }

/** True when [parameters] can take the arguments of [call], as far as the file writes both. */
internal fun takes(parameters: List<KtParameter>, call: KtCallExpression): Boolean {
    val set = settings(call, parameters) ?: return false
    if (parameters.any { it !in set && !it.hasDefaultValue() && !it.isVarArg }) return false
    return set.all { (parameter, arguments) -> arguments.none { isOtherLiteral(it, parameter.typeReference) } }
}

/** True for a string where [type] is one of Kotlin's own that holds none, and for a number where it is a string's. */
private fun isOtherLiteral(value: KtExpression?, type: KtTypeReference?): Boolean {
    val name = simpleTypeName(type) ?: return false
    if (name !in BASIC_TYPES) return false
    return when (val written = unwrap(value)) {
        is KtStringTemplateExpression -> name !in TEXT_TYPES
        is KtConstantExpression -> name in TEXT_TYPES && written.text != "null"
        else -> false
    }
}

/** The parameter each argument of [call] sets, of these [parameters]; null when an argument has no place among them. */
internal fun settings(call: KtCallExpression, parameters: List<KtParameter>): Map<KtParameter, List<KtExpression?>>? {
    val set = HashMap<KtParameter, MutableList<KtExpression?>>()
    val vararg = parameters.indexOfFirst { it.isVarArg }
    call.valueArguments.forEachIndexed { index, argument ->
        val name = argument.getArgumentName()?.asName?.asString()
        val parameter = when {
            name != null -> parameters.firstOrNull { it.name == name }
            argument is KtLambdaArgument -> parameters.lastOrNull()
            vararg in 0..index -> parameters[vararg]
            else -> parameters.getOrNull(index)
        } ?: return null
        set.getOrPut(parameter) { ArrayList() } += argument.getArgumentExpression()
    }
    return set
}

/** The last name of a type as written, without `?` and type arguments; null for a function type. */
internal fun simpleTypeName(reference: KtTypeReference?): String? {
    var element = reference?.typeElement
    while (element is KtNullableType) element = element.innerType
    return (element as? KtUserType)?.referencedName
}

private const val INVOKE = "invoke"
private val TEXT_TYPES = setOf("String", "CharSequence")
private val BASIC_TYPES = TEXT_TYPES + setOf("Char", "Boolean", "Byte", "Short", "Int", "Long", "Float", "Double", "UInt", "ULong", "Unit")
