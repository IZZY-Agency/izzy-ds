package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtNullableType
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtStringTemplateExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtTypeAlias
import org.jetbrains.kotlin.psi.KtTypeParameter
import org.jetbrains.kotlin.psi.KtTypeReference
import org.jetbrains.kotlin.psi.KtUserType

/**
 * Reads of a system inset, the amounts no token can replace: `bars.calculateTopPadding()` on a `PaddingValues`,
 * `insets.asPaddingValues()` and `insets.getTop(density).toDp()` on a `WindowInsets`.
 *
 * There are no types here, so a receiver is refused only when the file tells it is something else: by its declared
 * type, the value it is initialised with, a same-file class, object or function, or an import of the same name from
 * another library. A receiver the file says nothing about (a lambda's parameter, another object's property, a
 * function of another file) is taken by the member's name. Everything is walked in loops.
 */
internal class Insets(private val names: Names, private val declarations: () -> Map<String, List<KtNamedDeclaration>>) {

    /** True when [value], without parentheses and signs, is one inset read as a `Dp` or as `PaddingValues`. */
    fun isRead(value: KtExpression?): Boolean {
        val call = selectedCall(value) ?: return false
        val callee = names.callee(call) ?: return false
        val receiver = (value as? KtQualifiedExpression)?.receiverExpression
        val arguments = call.valueArguments.size
        return when (val name = callee.simpleName) {
            AS_PADDING_VALUES -> arguments <= 1 && isLayoutExtension(callee) && isReceiver(call, receiver, WINDOW_INSETS_TYPES)
            TO_DP -> arguments == 0 && !callee.exact && isPixelRead(receiver)
            in PADDING_READS -> arguments == PADDING_READS[name] &&
                (if (name in PADDING_READ_EXTENSIONS) isLayoutExtension(callee) else !callee.exact) &&
                isReceiver(call, receiver, PADDING_VALUES_TYPES)
            else -> false
        }
    }

    /**
     * The result of `with(density) { … }` or `density.run { … }` when it is an inset read or a sum that holds one:
     * pixels become a `Dp` only inside a `Density`. Null for any other call, which stays opaque: a function of the
     * project under one of these names, other arguments, or a lambda that can return another value early.
     */
    fun densityResult(call: KtCallExpression): KtExpression? {
        val callee = names.callee(call) ?: return null
        val member = isMemberCall(call)
        if (!callee.names(KOTLIN, if (member) RUN else WITH) || declarations()[calleeName(call)] != null) return null
        if (call.valueArguments.size != (if (member) 1 else 2)) return null
        val lambda = call.valueArguments.last().getArgumentExpression() as? KtLambdaExpression ?: return null
        return names.onlyResult(lambda)?.takeIf(::sumHoldsRead)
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
            }
        }
        return false
    }

    /** `insets.getTop(density)`, itself or behind a `val`: an inset in pixels. */
    private fun isPixelRead(value: KtExpression?): Boolean {
        val read = initial(value, throughVar = false) as? KtQualifiedExpression ?: return false
        val call = selectedCall(read) ?: return false
        val callee = names.callee(call) ?: return false
        return !callee.exact && call.valueArguments.size == PIXEL_READS[callee.simpleName] &&
            mayBe(read.receiverExpression, WINDOW_INSETS_TYPES)
    }

    /** Compose's own extension: under its name, or imported (an alias too) from the layout package. */
    private fun isLayoutExtension(callee: Callee): Boolean = callee.names(WINDOW_INSETS_PACKAGE, callee.simpleName)

    /** The receiver [call] is made on, written or implicit, may be one of [types]. */
    private fun isReceiver(call: KtCallExpression, receiver: KtExpression?, types: Set<String>): Boolean =
        if (receiver != null) mayBe(receiver, types)
        else declarations()[calleeName(call)] == null && isImplicitReceiver(call, types)

    /** False when the file tells that [receiver] is none of [types]. */
    private fun mayBe(receiver: KtExpression, types: Set<String>): Boolean {
        var wanted = types
        var current = initial(receiver)
        while (true) {
            val value = current ?: return false
            if (value is KtConstantExpression || value is KtStringTemplateExpression || value is KtLambdaExpression) return false
            if (value is KtThisExpression) return isThis(value, wanted)
            if (value is KtNameReferenceExpression) return isName(value, wanted)
            val call = selectedCall(value)
            if (call == null) return value !is KtQualifiedExpression || !isForeignOwner(value)
            val callee = names.callee(call) ?: return true
            val on = (value as? KtQualifiedExpression)?.receiverExpression
            when {
                // The app's own amounts, which no other site judges. (`PaddingValues(…)` is judged where it is built.)
                callee.simpleName == WINDOW_INSETS -> return false
                on != null && callee.simpleName == AS_PADDING_VALUES -> {
                    if (wanted != PADDING_VALUES_TYPES) return false
                    wanted = WINDOW_INSETS_TYPES
                    current = initial(on)
                }
                on != null && callee.simpleName in INSETS_OPERATORS && wanted == WINDOW_INSETS_TYPES -> current = initial(on)
                on == null -> return isResult(calleeName(call), wanted)
                else -> return true
            }
        }
    }

    /**
     * [expression], or what the same-file property without a declared type that it names is initialised with. A `var`
     * keeps the type of its initializer but not the value, so [throughVar] is for a question about the type.
     */
    private fun initial(expression: KtExpression?, throughVar: Boolean = true): KtExpression? {
        var current = unwrap(expression)
        val seen = HashSet<KtNamedDeclaration>()
        while (true) {
            val remembered = (current as? KtCallExpression)?.let(names::rememberedResult)
            if (remembered != null) {
                current = unwrap(remembered)
                continue
            }
            val name = current as? KtNameReferenceExpression ?: return current
            val property = names.binding(name.getReferencedName(), name) as? KtProperty ?: return current
            if (property.typeReference != null || property.hasDelegate() || property.getter != null) return current
            if (property.isVar && !throughVar) return current
            if (!seen.add(property)) return null
            current = unwrap(property.initializer ?: return current)
        }
    }

    /** A name [initial] cannot follow further: judged by its declared type or by the same-file object it is. */
    private fun isName(value: KtNameReferenceExpression, types: Set<String>): Boolean {
        val binding = names.binding(value.getReferencedName(), value)
        if (binding != null) return (binding as? KtCallableDeclaration)?.typeReference?.let { isType(it, types) } ?: true
        val owners = declarations()[value.getReferencedName()].orEmpty().filterIsInstance<KtClassOrObject>()
        return owners.isEmpty() || owners.any { isSubtype(it, types) }
    }

    /** What a bare call returns, by its same-file declarations: a class it builds, a function's declared type. */
    private fun isResult(name: String?, types: Set<String>): Boolean {
        val found = declarations()[name].orEmpty().filter { it is KtNamedFunction || it is KtClassOrObject }
        return found.isEmpty() || found.any { declaration ->
            if (declaration is KtClassOrObject) isSubtype(declaration, types)
            else (declaration as KtNamedFunction).typeReference?.let { isType(it, types) } ?: true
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
     * `this`: the receiver of the nearest extension or class. Inside a lambda that may bring its own receiver
     * (`with(bars) { this.calculateTopPadding() }`) or under a label it is unknown, so it is not refused.
     */
    private fun isThis(value: KtThisExpression, types: Set<String>): Boolean {
        if (value.getLabelName() != null) return true
        if (names.enclosingLambdas(value).any { (_, call) -> !isReceiverless(call?.let(names::callee)) }) return true
        val owner = receiverOwners(value).firstOrNull() ?: return false
        return holdsReceiver(owner, types)
    }

    /** A bare `calculateTopPadding()`: an enclosing extension or class must be one on [types]. */
    private fun isImplicitReceiver(call: KtCallExpression, types: Set<String>): Boolean =
        receiverOwners(call).any { holdsReceiver(it, types) }

    /** The declarations around [element] that give it a `this`, nearest first. */
    private fun receiverOwners(element: PsiElement): Sequence<PsiElement> =
        generateSequence(element.parent) { it.parent }.filter {
            it is KtClassOrObject || (it is KtCallableDeclaration && it.receiverTypeReference != null)
        }

    private fun holdsReceiver(owner: PsiElement, types: Set<String>): Boolean =
        if (owner is KtClassOrObject) isSubtype(owner, types)
        else isType((owner as KtCallableDeclaration).receiverTypeReference, types)

    private fun isType(reference: KtTypeReference?, types: Set<String>): Boolean = anyIsType(listOf(reference), types)

    private fun isSubtype(owner: KtClassOrObject, types: Set<String>): Boolean =
        anyIsType(owner.superTypeListEntries.map { it.typeReference }, types)

    /** True when a reference names one of [types], through same-file aliases, supertypes and type parameters' bounds. */
    private fun anyIsType(references: List<KtTypeReference?>, types: Set<String>): Boolean {
        val pending = ArrayList(references)
        val seen = HashSet<KtNamedDeclaration>()
        while (pending.isNotEmpty()) {
            val written = typeName(pending.removeAt(pending.lastIndex)) ?: continue
            val root = written.substringBefore('.')
            val declared = declarations()[root].orEmpty()
                .filter { it is KtTypeAlias || it is KtClassOrObject || it is KtTypeParameter }
            if (declared.isEmpty()) {
                val imported = names.imports[root]
                val full = if (imported != null) imported + written.removePrefix(root) else written
                if (types.any { full == "$WINDOW_INSETS_PACKAGE.$it" || (imported == null && full == it) }) return true
            }
            for (declaration in declared) {
                if (!seen.add(declaration)) continue
                when (declaration) {
                    is KtTypeAlias -> pending.add(declaration.getTypeReference())
                    is KtTypeParameter -> pending.add(declaration.extendsBound)
                    is KtClassOrObject -> declaration.superTypeListEntries.forEach { pending.add(it.typeReference) }
                }
            }
        }
        return false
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
