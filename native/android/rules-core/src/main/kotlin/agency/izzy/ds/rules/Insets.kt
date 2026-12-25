package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtClass
import org.jetbrains.kotlin.psi.KtClassBody
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtDelegatedSuperTypeEntry
import org.jetbrains.kotlin.psi.KtDestructuringDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclarationEntry
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtForExpression
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtNullableType
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtReturnExpression
import org.jetbrains.kotlin.psi.KtStringTemplateExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtThrowExpression
import org.jetbrains.kotlin.psi.KtTypeAlias
import org.jetbrains.kotlin.psi.KtTypeParameter
import org.jetbrains.kotlin.psi.KtTypeReference
import org.jetbrains.kotlin.psi.KtUserType
import org.jetbrains.kotlin.psi.KtWhenExpression

/** What a part of an inset's expression must be. [ANY] is a value that only has to hide no amount of the app's own. */
private enum class Kind(val types: Set<String>) {
    PADDING(PADDING_VALUES_TYPES), INSETS(WINDOW_INSETS_TYPES), PIXELS(emptySet()), DP(emptySet()), ANY(emptySet())
}

/**
 * One of Compose's functions on an inset: what it [gives], the kind of its receiver, how many arguments it has and what
 * they must be. An [extension] is imported; a member is not.
 */
private class InsetCall(
    val gives: Kind,
    val receiver: Kind,
    val arguments: IntRange,
    val extension: Boolean,
    val argument: Kind = Kind.ANY,
)

/** The closed list of the functions an accepted inset is read with. */
private val INSET_CALLS: Map<String, InsetCall> = buildMap {
    PADDING_READS.forEach { (name, count) ->
        put(name, InsetCall(Kind.DP, Kind.PADDING, count..count, name in PADDING_READ_EXTENSIONS))
    }
    PIXEL_READS.forEach { (name, count) -> put(name, InsetCall(Kind.PIXELS, Kind.INSETS, count..count, extension = false)) }
    put(TO_DP, InsetCall(Kind.DP, Kind.PIXELS, 0..0, extension = false))
    put(AS_PADDING_VALUES, InsetCall(Kind.PADDING, Kind.INSETS, 0..1, extension = true))
    put(ONLY, InsetCall(Kind.INSETS, Kind.INSETS, 1..1, extension = true))
    INSETS_OPERATORS.forEach { put(it, InsetCall(Kind.INSETS, Kind.INSETS, 1..1, extension = true, argument = Kind.INSETS)) }
}

/** A part of an expression still to be judged. */
private typealias Part = Pair<KtExpression?, Kind>

/**
 * Reads of a system inset, the amounts no token can replace: `bars.calculateTopPadding()` on a `PaddingValues`,
 * `insets.asPaddingValues()` and `insets.getTop(density).toDp()` on a `WindowInsets`.
 *
 * The accepted forms are a closed list ([INSET_CALLS] and what [parts] reads), and every part of one that the file shows
 * is judged: a form that is not on the list, or an amount of the app's own anywhere in it, is no inset. There are no
 * types here, so what comes from outside the file's sight (a lambda's parameter, a function of another file) is
 * accepted when the file does not tell that it is something else. Everything is walked in loops.
 */
internal class Insets(private val names: Names, private val declarations: () -> Map<String, List<KtNamedDeclaration>>) {

    /**
     * True when [value], without parentheses and signs, is one inset read as a `Dp` or as `PaddingValues`; where
     * [pixels] go, `insets.getTop(density)` is one too.
     */
    fun isRead(value: KtExpression?, pixels: Boolean = false): Boolean {
        val call = selectedCall(value) ?: return false
        val gives = INSET_CALLS[names.callee(call)?.simpleName]?.gives
        return (gives == Kind.DP || gives == Kind.PADDING || (pixels && gives == Kind.PIXELS)) && holds(value, gives)
    }

    /**
     * True when [value] is a side of a system inset read through AndroidX, which is pixels:
     * `insets.getInsets(WindowInsetsCompat.Type.ime()).top`, also through a `val`. The type of `insets` must be written
     * in the file and be AndroidX's.
     */
    fun isCompatRead(value: KtExpression): Boolean {
        val side = ((value as? KtQualifiedExpression)?.selectorExpression as? KtNameReferenceExpression)?.getReferencedName()
        if (side !in INSET_SIDES) return false
        var read = unwrap((value as KtQualifiedExpression).receiverExpression)
        val seen = HashSet<KtNamedDeclaration>()
        while (read is KtNameReferenceExpression) {
            val held = names.binding(read.getReferencedName(), read) as? KtProperty ?: return false
            if (held.isVar || !seen.add(held)) return false
            read = unwrap(held.initializer)
        }
        val call = selectedCall(read)?.takeIf { it.valueArguments.size == 1 && calleeName(it) in COMPAT_READS } ?: return false
        val written = declaredType((read as? KtQualifiedExpression)?.receiverExpression)
        val type = resolvedType(written) ?: return false
        // A class of the file, nested ones too, can be what the name means.
        val rivals = typesNamed(typeName(written)!!.substringBefore('.')) + typesNamed(COMPAT_INSETS.second)
        if (rivals.any { it is KtClassOrObject }) return false
        return isMemberCall(call) && names.isImported(type, type.contains('.'), COMPAT_INSETS.first, COMPAT_INSETS.second)
    }

    /**
     * The [scopeResult] of [call] when it is an inset read or a sum that holds one: pixels become a `Dp` only inside a
     * `Density`.
     */
    fun densityResult(call: KtCallExpression): KtExpression? = scopeResult(call)?.takeIf(::sumHoldsRead)

    /**
     * The result of `with(density) { … }` or `density.run { … }`. Null for any other call, which stays opaque: a
     * function of the project under one of these names, other arguments, or a lambda that can return another value early.
     */
    fun scopeResult(call: KtCallExpression): KtExpression? {
        val callee = names.callee(call) ?: return null
        val member = isMemberCall(call)
        if (!callee.names(KOTLIN, if (member) RUN else WITH) || declarations()[calleeName(call)] != null) return null
        if (call.valueArguments.size != (if (member) 1 else 2)) return null
        val density = if (member) (call.parent as KtQualifiedExpression).receiverExpression
        else call.valueArguments.first().getArgumentExpression()
        if (!holds(density, Kind.ANY)) return null
        val lambda = call.valueArguments.last().getArgumentExpression() as? KtLambdaExpression ?: return null
        return names.onlyResult(lambda)
    }

    /**
     * The operands of a clamp or a pick over `Dp`s ([DP_CLAMPS], [DP_PICKS]), each to be judged in its place; null when
     * [value] is no such call. An operand that is a bare literal is no `Dp`, so the call is not one of these.
     */
    fun clampOperands(value: KtExpression?): List<KtExpression?>? {
        val call = selectedCall(value) ?: return null
        val callee = names.callee(call) ?: return null
        val name = callee.simpleName
        val receiver = (value as? KtQualifiedExpression)?.receiverExpression
        val clamped = DP_CLAMPS[name]
        val listed = when {
            clamped != null -> receiver != null && call.valueArguments.size == clamped && !isShadowed(call, receiver, DP_TYPES) &&
                CLAMP_PACKAGES.any { callee.names(it, name) }
            name in DP_PICKS -> declarations()[calleeName(call)] == null && callee.isTopLevel(DP_PICKS.getValue(name) to name) &&
                (call.valueArguments.size == 2 || (call.valueArguments.size > 2 && DP_PICKS[name] == KOTLIN_COMPARISONS))
            else -> false
        }
        if (!listed || call.valueArguments.any { it.getSpreadElement() != null }) return null
        val operands = call.valueArguments.map { it.getArgumentExpression() } + listOfNotNull(receiver.takeIf { clamped != null })
        return operands.takeIf { all ->
            all.none { unwrap(it).let { term -> term is KtConstantExpression || term is KtLambdaExpression || term is KtStringTemplateExpression } }
        }
    }

    private fun sumHoldsRead(sum: KtExpression): Boolean {
        val pending = ArrayList<KtExpression?>().apply { add(sum) }
        while (pending.isNotEmpty()) {
            val term = unwrap(pending.removeAt(pending.lastIndex))
            if (term is KtBinaryExpression && (term.operationToken == KtTokens.PLUS || term.operationToken == KtTokens.MINUS)) {
                pending.add(term.left)
                pending.add(term.right)
            } else if (isRead(term)) {
                return true
            } else {
                clampOperands(term)?.let(pending::addAll)
            }
        }
        return false
    }

    /**
     * True when [start] is a [kind], with every part of it that the file shows. A part is judged once; one that only
     * leads back to itself (`val a = b; val b = a`) never comes to a value, so it holds nothing.
     */
    private fun holds(start: KtExpression?, kind: Kind): Boolean {
        val pending = ArrayList<Part>()
        val seen = HashSet<Part>()
        var grounded = false
        pending.add(start to kind)
        while (pending.isNotEmpty()) {
            val (written, wanted) = pending.removeAt(pending.lastIndex)
            val parts = parts(unwrap(written) ?: return false, wanted) ?: return false
            if (parts.isEmpty()) grounded = true
            parts.filterTo(pending, seen::add)
        }
        return grounded
    }

    /** What must hold for [value] to be a [kind]: empty when it is one as it stands, null when it is none. */
    private fun parts(value: KtExpression, kind: Kind): List<Part>? = when {
        value is KtIfExpression -> listOf(value.then to kind, value.`else` to kind)
        value is KtWhenExpression -> value.entries.map { it.expression to kind }.ifEmpty { null }
        // A branch's result; the locals it reads are followed by their names.
        value is KtBlockExpression -> value.statements.lastOrNull()?.let { listOf(it to kind) }
        value is KtBinaryExpression -> listOf(value.left to kind, value.right to kind).takeIf {
            value.operationToken == KtTokens.ELVIS || (kind == Kind.ANY && value.operationToken == KtTokens.PLUS)
        }
        value is KtThrowExpression || value is KtReturnExpression -> emptyList()
        value is KtNameReferenceExpression -> nameParts(value, kind)
        value is KtThisExpression -> thisParts(value, kind)
        selectedCall(value) != null -> callParts(value, selectedCall(value)!!, kind)
        value is KtQualifiedExpression -> propertyReadParts(value, kind)
        kind != Kind.ANY -> null
        value is KtConstantExpression -> emptyList<Part>().takeIf { !isRawNumber(value) }
        value is KtStringTemplateExpression -> emptyList()
        value is KtLambdaExpression -> names.onlyResult(value)?.let { listOf(it to kind) }
        else -> null
    }

    /** A name: by the binding it reads, else by what the file declares under it, else unknown. */
    private fun nameParts(value: KtNameReferenceExpression, kind: Kind): List<Part>? {
        val name = value.getReferencedName()
        val binding = names.binding(name, value)
        return when {
            binding is KtProperty -> propertyParts(binding, kind)
            binding is KtParameter -> parameterParts(binding, kind)
            binding is KtDestructuringDeclarationEntry -> entryParts(binding, kind)
            kind == Kind.PIXELS -> null
            name == IMPLICIT_LAMBDA_PARAMETER && names.imports[name] == null -> implicitParameterParts(value, kind)
            else -> memberParts(name, kind)
        }
    }

    /** What a `val` holds; a `var` may hold anything by the time it is read, so it is no inset. */
    private fun propertyParts(property: KtProperty, kind: Kind): List<Part>? {
        if (kind != Kind.ANY && (property.isVar || !mayBe(property.typeReference, kind))) return null
        val getter = property.getter
        return when {
            property.hasDelegate() -> listOf(property.delegateExpression to kind)
            getter != null -> if (getter.hasBlockBody()) null else listOf(getter.bodyExpression to kind)
            property.initializer != null -> listOf(property.initializer to kind)
            kind == Kind.ANY || isAbstract(property) -> emptyList()
            else -> null
        }
    }

    private fun isAbstract(property: KtProperty): Boolean = property.hasModifier(KtTokens.ABSTRACT_KEYWORD) ||
        ((property.parent as? KtClassBody)?.parent as? KtClass)?.isInterface() == true

    /** A parameter is a runtime value, but its default, a loop's range and a scope function's subject are in sight. */
    private fun parameterParts(parameter: KtParameter, kind: Kind): List<Part>? {
        val holder = parameter.parent
        val function = holder?.parent
        return when {
            kind == Kind.PIXELS || !mayBe(parameter.typeReference, kind) -> null
            kind != Kind.ANY && parameter.isMutable -> null
            holder is KtForExpression -> listOf(holder.loopRange to Kind.ANY)
            function is KtFunctionLiteral -> lambdaParameterParts(names.ownerOf(function.parent as KtLambdaExpression), kind)
            parameter.defaultValue != null -> listOf(parameter.defaultValue to kind)
            else -> emptyList()
        }
    }

    /** `val (a, b) = x`, `{ (a, b) -> … }`: one component of a value that is judged as a whole. */
    private fun entryParts(entry: KtDestructuringDeclarationEntry, kind: Kind): List<Part>? {
        if (kind == Kind.PIXELS || !mayBe(entry.typeReference, kind)) return null
        val declaration = entry.parent as? KtDestructuringDeclaration ?: return null
        val parameter = declaration.parent as? KtParameter ?: return listOf(declaration.initializer to Kind.ANY)
        return parameterParts(parameter, Kind.ANY)
    }

    /** `it`: the parameter of the nearest lambda that can have one; what a call that is not known hands it is unknown. */
    private fun implicitParameterParts(value: KtNameReferenceExpression, kind: Kind): List<Part> =
        lambdaParameterParts(implicitParameterCall(value), kind)

    /** The call whose lambda gives `it` at [value]. */
    fun implicitParameterCall(value: KtExpression): KtCallExpression? = names.enclosingLambdas(value).map { (lambda) -> lambda }
        .firstOrNull { it.valueParameters.isEmpty() && !hasNoParameter(names.ownerOf(it)) }?.let(names::ownerOf)

    /** True for the calls whose lambda is known to take no parameter: a remembering one, `with`, `run` and `apply`. */
    private fun hasNoParameter(call: KtCallExpression?): Boolean = names.isRemembering(call) || scopeSubject(call) != null ||
        call?.let(names::callee)?.names(KOTLIN, RUN) == true

    /** `x.let { … }` hands its subject to the lambda, `list.forEach { … }` an element; any other [call] is unknown. */
    private fun lambdaParameterParts(call: KtCallExpression?, kind: Kind): List<Part> {
        val callee = call?.let(names::callee)
        if (call == null || !isMemberCall(call) || !isReceiverless(callee)) return emptyList()
        val subject = (call.parent as KtQualifiedExpression).receiverExpression
        return listOf(subject to if (callee?.simpleName in SUBJECT_SCOPES) kind else Kind.ANY)
    }

    /**
     * A name no binding in scope explains: every property and constructor property of the file under it, and every class
     * or object, must be a [kind]. A name the file does not declare is unknown.
     */
    private fun memberParts(name: String, kind: Kind): List<Part>? {
        if (kind == Kind.ANY) return emptyList()
        val parts = ArrayList<Part>()
        for (declaration in declarations()[name].orEmpty()) {
            parts += when {
                declaration is KtProperty && !declaration.isLocal -> propertyParts(declaration, kind)
                declaration is KtParameter && declaration.hasValOrVar() -> parameterParts(declaration, kind)
                declaration is KtClassOrObject -> emptyList<Part>().takeIf { isSubtype(declaration, kind) }
                else -> emptyList()
            } ?: return null
        }
        return parts
    }

    /** `state.bars`, `WindowInsets.systemBars`: by the file's own members of that name, on a value that hides nothing. */
    private fun propertyReadParts(value: KtQualifiedExpression, kind: Kind): List<Part>? {
        if (kind == Kind.PIXELS || (kind != Kind.ANY && isForeignOwner(value))) return null
        val name = (value.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() ?: return null
        return memberParts(name, kind)?.plus(value.receiverExpression to Kind.ANY)
    }

    private fun callParts(value: KtExpression, call: KtCallExpression, kind: Kind): List<Part>? {
        if (names.isRemembering(call)) return names.rememberedResult(call)?.let { listOf(it to kind) }
        val arguments = call.valueArguments.map { it.getArgumentExpression() }
        val callee = names.callee(call)
        if (callee == null) {
            // `bars()`, a parameter that is a function: what it returns is not known.
            val function = calleeName(call)?.let { names.binding(it, call) } as? KtParameter
            return arguments.map { it to Kind.ANY }.takeIf { function != null && kind != Kind.PIXELS }
        }
        val isPackaged = (callee.receiver as? Path.Static)?.isPackage == true
        val receiver = (value as? KtQualifiedExpression)?.receiverExpression?.takeIf { !isPackaged }
        val known = INSET_CALLS[callee.simpleName]
        if (known != null && kind != Kind.ANY) {
            if (known.gives != kind || arguments.size !in known.arguments || !isComposes(call, callee, receiver, known)) return null
            val on = if (receiver != null) listOf(receiver to known.receiver) else implicitParts(call, known.receiver)
            return on?.plus(arguments.map { it to known.argument })
        }
        return when {
            kind == Kind.PIXELS || kind == Kind.DP -> null
            isBuilder(callee) -> emptyList<Part>().takeIf { isJudgedOrEmpty(callee, arguments, receiver, kind) }
            kind != Kind.ANY && !isUnknownCall(call, receiver, kind) -> null
            else -> listOfNotNull(receiver).plus(arguments).map { it to Kind.ANY }
        }
    }

    /**
     * [call] is Compose's: an extension under its name, or imported (an alias too) from the layout package, or a member,
     * which no import names. An extension the file declares under the written name comes first when it [shadows].
     */
    private fun isComposes(call: KtCallExpression, callee: Callee, receiver: KtExpression?, known: InsetCall): Boolean {
        val taken = if (known.receiver == Kind.PIXELS) PIXEL_TYPES else known.receiver.types.flatMapTo(HashSet()) {
            listOf(it, "$WINDOW_INSETS_PACKAGE.$it")
        }
        if (isShadowed(call, receiver, taken)) return false
        return if (known.extension) callee.names(WINDOW_INSETS_PACKAGE, callee.simpleName) else !callee.exact
    }

    /**
     * True when an extension of the file can be what [call] names: it takes as many arguments, and its receiver is one
     * of the types [taken], any type at all, or the type [receiver] is declared with. One on another type is no rival.
     */
    private fun isShadowed(call: KtCallExpression, receiver: KtExpression?, taken: Set<String>): Boolean {
        val count = call.valueArguments.size
        return declarations()[calleeName(call)].orEmpty().any { own ->
            if (own !is KtNamedFunction || own.receiverTypeReference == null) return@any false
            val parameters = own.valueParameters
            if (count < parameters.count { !it.hasDefaultValue() && !it.isVarArg }) return@any false
            if (count > parameters.size && parameters.none { it.isVarArg }) return@any false
            val type = resolvedType(own.receiverTypeReference) ?: return@any false
            type in ANY_TYPES || type in taken || type == resolvedType(declaredType(receiver))
        }
    }

    private fun declaredType(value: KtExpression?): KtTypeReference? = (unwrap(value) as? KtNameReferenceExpression)
        ?.let { names.binding(it.getReferencedName(), it) as? KtCallableDeclaration }?.typeReference

    /** The type [reference] names, as the imports resolve it, through same-file aliases and type parameters' bounds. */
    private fun resolvedType(reference: KtTypeReference?): String? {
        var written = typeName(reference) ?: return null
        val seen = HashSet<KtNamedDeclaration>()
        while (true) {
            val declared = typesNamed(written).firstOrNull { it !is KtClassOrObject }?.takeIf(seen::add) ?: break
            val next = if (declared is KtTypeParameter) declared.extendsBound ?: return ANY_TYPES.first()
            else (declared as KtTypeAlias).getTypeReference()
            written = typeName(next) ?: return null
        }
        val root = written.substringBefore('.')
        return names.imports[root]?.plus(written.removePrefix(root)) ?: written
    }

    /** `WindowInsets(…)`, `PaddingValues.Absolute(…)`: a call that builds amounts of the app's own. */
    private fun isBuilder(callee: Callee): Boolean {
        val owner = (callee.receiver as? Path.Static)?.name?.substringAfterLast('.')
        return callee.simpleName in AMOUNT_BUILDERS || owner == PADDING_VALUES || callee.name.contains("$PADDING_VALUES.")
    }

    /** `PaddingValues(…)` and Compose's `WindowInsets(…)` are judged where they are built; no other builder is read. */
    private fun isJudgedOrEmpty(callee: Callee, arguments: List<KtExpression?>, receiver: KtExpression?, kind: Kind): Boolean =
        receiver == null && when {
            callee.names(WINDOW_INSETS_PACKAGE, PADDING_VALUES) -> kind != Kind.INSETS
            callee.names(WINDOW_INSETS_PACKAGE, WINDOW_INSETS) -> kind != Kind.PADDING &&
                (arguments.all(::isZero) || names.isImported(callee, WINDOW_INSETS_PACKAGE, WINDOW_INSETS))
            else -> false
        }

    /** `0`, `0.dp`. */
    private fun isZero(value: KtExpression?): Boolean {
        val amount = unwrap(value)
        val unit = ((amount as? KtQualifiedExpression)?.selectorExpression as? KtNameReferenceExpression)?.getReferencedName()
        return isZeroLiteral(if (unit in RAW_UNIT_PROPERTIES) (amount as KtQualifiedExpression).receiverExpression else amount)
    }

    /**
     * A function that is not on the list, by its same-file declarations: a class it builds, a function's declared type.
     * One of another file is unknown; an extension or a member of this one is not read.
     */
    private fun isUnknownCall(call: KtCallExpression, receiver: KtExpression?, kind: Kind): Boolean {
        val found = declarations()[calleeName(call)].orEmpty()
            .filter { it is KtNamedFunction || it is KtClassOrObject || it is KtTypeAlias }
        if (found.isEmpty()) return true
        return receiver == null && found.any {
            when (it) {
                is KtClassOrObject -> isSubtype(it, kind)
                is KtNamedFunction -> mayBe(it.typeReference, kind)
                else -> false
            }
        }
    }

    /** True for a member path of another library's `WindowInsets` or `PaddingValues` (`WindowInsets.systemBars`). */
    private fun isForeignOwner(value: KtQualifiedExpression): Boolean {
        val path = names.path(value) as? Path.Static ?: return false
        return path.exact && listOf(WINDOW_INSETS, PADDING_VALUES).any { owner ->
            owner in path.name.split('.') && !path.startsWith(WINDOW_INSETS_PACKAGE, owner)
        }
    }

    /**
     * `this`: what the extension, class or scope function around it makes it, the nearest one or the one its label
     * names. The lambda of a call that is not known may bring its own receiver: under its label it is unknown, and
     * without a label the next one out is judged, if there is one.
     */
    private fun thisParts(value: KtThisExpression, kind: Kind): List<Part>? {
        if (kind == Kind.ANY) return emptyList()
        val label = value.getLabelName()
        var unknown = false
        for (owner in generateSequence(value.parent) { it.parent }) {
            if (owner is KtLambdaExpression) {
                if (label != null && label !in names.labelsOf(owner)) continue
                val call = names.ownerOf(owner)
                scopeSubject(call)?.let { return listOf(it to kind) }
                if (label != null) return emptyList()
                if (!isReceiverless(call?.let(names::callee))) unknown = true
            } else if (isReceiverOwner(owner) && (label == null || (owner as KtNamedDeclaration).name == label)) {
                return emptyList<Part>().takeIf { holdsReceiver(owner, kind) }
            }
        }
        return emptyList<Part>().takeIf { unknown }
    }

    /** What Kotlin's `with(x) { … }`, `x.run { … }` or `x.apply { … }` makes the receiver; null for another [call]. */
    fun scopeSubject(call: KtCallExpression?): KtExpression? {
        val callee = call?.let(names::callee) ?: return null
        if (declarations()[calleeName(call)] != null) return null
        if (!isMemberCall(call)) return call.valueArguments.first().getArgumentExpression().takeIf { callee.names(KOTLIN, WITH) }
        val scoped = callee.names(KOTLIN, RUN) || callee.names(KOTLIN, APPLY)
        return (call.parent as KtQualifiedExpression).receiverExpression.takeIf { scoped }
    }

    /**
     * A bare `calculateTopPadding()`, which no member or top-level function of the file explains: it is read on one of the subjects of the
     * `with`, `run` and `apply` around it, so none of them may hide an amount; without one, an enclosing extension or
     * class must be one on a [kind].
     */
    private fun implicitParts(call: KtCallExpression, kind: Kind): List<Part>? {
        // An extension of the file is weighed by [isComposes].
        val own = declarations()[calleeName(call)].orEmpty()
        if (own.any { it !is KtNamedFunction || it.receiverTypeReference == null }) return null
        val subjects = names.enclosingLambdas(call).mapNotNull { (lambda) -> scopeSubject(names.ownerOf(lambda)) }.toList()
        if (subjects.isNotEmpty()) return subjects.map { it to Kind.ANY }
        return emptyList<Part>().takeIf { receiverOwners(call).any { holdsReceiver(it, kind) } }
    }

    /** The declarations around [element] that give it a `this`, nearest first. */
    private fun receiverOwners(element: PsiElement): Sequence<PsiElement> =
        generateSequence(element.parent) { it.parent }.filter(::isReceiverOwner)

    private fun isReceiverOwner(element: PsiElement): Boolean =
        element is KtClassOrObject || (element is KtCallableDeclaration && element.receiverTypeReference != null)

    private fun holdsReceiver(owner: PsiElement, kind: Kind): Boolean =
        if (owner is KtClassOrObject) isSubtype(owner, kind)
        else mayBe((owner as KtCallableDeclaration).receiverTypeReference, kind)

    /**
     * False when the declared type [reference] tells that a value is no [kind]. Without one it is unknown, and so is a
     * type the file does not declare: it may be a subtype.
     */
    private fun mayBe(reference: KtTypeReference?, kind: Kind): Boolean =
        reference == null || kind.types.isEmpty() || anyMayBe(listOf(reference), kind)

    private fun isSubtype(owner: KtClassOrObject, kind: Kind): Boolean =
        kind.types.isEmpty() || (!givesOwnAmount(owner, kind) && anyMayBe(owner.superTypeListEntries.map { it.typeReference }, kind))

    /** Same-file aliases, type parameters' bounds and classes' supertypes are followed; one [kind] on the way is enough. */
    private fun anyMayBe(references: List<KtTypeReference?>, kind: Kind): Boolean {
        val pending = ArrayList(references)
        val seen = HashSet<KtNamedDeclaration>()
        while (pending.isNotEmpty()) {
            val written = typeName(pending.removeAt(pending.lastIndex)) ?: continue
            val declared = if (typesNamed(written.substringBefore('.')).isEmpty()) emptyList()
            else typesNamed(written.substringAfterLast('.'))
            if (declared.isEmpty() && isOpen(written, kind)) return true
            for (declaration in declared) {
                if (!seen.add(declaration)) continue
                when (declaration) {
                    is KtTypeAlias -> pending.add(declaration.getTypeReference())
                    is KtTypeParameter -> pending.add(declaration.extendsBound ?: return true)
                    is KtClassOrObject -> if (!givesOwnAmount(declaration, kind)) {
                        declaration.superTypeListEntries.forEach { pending.add(it.typeReference) }
                    }
                }
            }
        }
        return false
    }

    private fun typesNamed(name: String): List<KtNamedDeclaration> = declarations()[name].orEmpty()
        .filter { it is KtTypeAlias || it is KtClassOrObject || it is KtTypeParameter }

    /** The type [written], which the file does not declare, is a [kind], or its name is not another inset type's. */
    private fun isOpen(written: String, kind: Kind): Boolean {
        val root = written.substringBefore('.')
        val imported = names.imports[root]
        val full = if (imported != null) imported + written.removePrefix(root) else written
        return kind.types.any { full == "$WINDOW_INSETS_PACKAGE.$it" || (imported == null && full == it) } ||
            full.split('.').none { it in AMOUNT_BUILDERS }
    }

    /** True when the same-file class [owner] writes one of a [kind]'s reads itself, or hands them to another value. */
    private fun givesOwnAmount(owner: KtClassOrObject, kind: Kind): Boolean {
        val reads = if (kind == Kind.PADDING) PADDING_READS.keys else PIXEL_READS.keys
        return owner.superTypeListEntries.any { it is KtDelegatedSuperTypeEntry } ||
            owner.declarations.any { it is KtNamedFunction && it.name in reads }
    }

    /** The dotted name of a type as written, without `?` and type arguments; null for a function type. */
    private fun typeName(reference: KtTypeReference?): String? {
        var element = reference?.typeElement
        while (element is KtNullableType) element = element.innerType
        val segments = ArrayList<String>()
        var type = element as? KtUserType ?: return null
        while (true) {
            segments.add(type.referencedName ?: return null)
            type = type.qualifier ?: break
        }
        segments.reverse()
        return segments.joinToString(".")
    }

    /** The call [value] is or ends in, through `.` and `?.`. */
    private fun selectedCall(value: KtExpression?): KtCallExpression? =
        value as? KtCallExpression ?: (value as? KtQualifiedExpression)?.selectorExpression as? KtCallExpression
}
