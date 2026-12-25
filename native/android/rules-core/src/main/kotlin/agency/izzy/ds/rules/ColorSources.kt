package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNullableType
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtProjectionKind
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtTypeReference
import org.jetbrains.kotlin.psi.KtUserType

/**
 * Decides from syntax alone whether an expression is a colour, for `DsRawValue`'s positional `copy(…)` rule.
 * [declarations] are the file's named declarations by name; a name is a colour only when every one of its same-file
 * declarations is, so a same-named `Offset` parameter elsewhere in the file keeps it out. Each name is resolved once
 * per instance, and a name met again while it is being resolved (a cycle) is not a colour.
 *
 * Colour sources: a `Color(…)` constructor or `Color.*` member (bare, through `Companion` or fully qualified); a
 * `Ds…Color.*` token; `MaterialTheme.colorScheme.*`; `LocalContentColor.current`; `<state>.value` of a
 * `State<Color>`; and a parameter or property declared `: Color` (`Color?`, fully qualified), delegated
 * `by animateColorAsState(…)`, or initialised with a colour source. An unlabelled `this.<name>` reads as `<name>`.
 */
internal class ColorSources(private val names: Names) {
    private val colorNames = HashMap<KtNamedDeclaration, Boolean>()
    private val colorStateNames = HashMap<KtNamedDeclaration, Boolean>()

    fun isColor(expression: KtExpression?): Boolean =
        when (val target = withoutThis(expression)) {
            is KtCallExpression -> calleeName(target) == COLOR_OWNER && !names.isOwnCall(target)
            is KtNameReferenceExpression -> everyDeclaration(target, colorNames, ::isColorDeclaration)
            is KtDotQualifiedExpression -> isQualifiedColor(target)
            else -> false
        }

    private fun isQualifiedColor(expression: KtDotQualifiedExpression): Boolean {
        val receiver = expression.receiverExpression
        val selector = expression.selectorExpression
        if (selector is KtCallExpression && calleeName(selector) == COLOR_OWNER) {
            return qualifiedName(receiver) in VALUE_OWNER_PACKAGES[COLOR_OWNER].orEmpty()
        }
        if (valueOwner(receiver, names) == COLOR_OWNER) return true
        if (selector is KtNameReferenceExpression && selector.getReferencedName() == STATE_VALUE &&
            isColorState(receiver)
        ) {
            return true
        }
        val name = qualifiedName(expression) ?: return false
        return COLOR_TOKEN_OWNER.matches(name.substringBefore('.')) ||
            COLOR_SOURCE_PREFIXES.any { name.startsWith(it) } ||
            name in COLOR_SOURCE_NAMES
    }

    /** A `State<Color>`: an `animateColorAsState(…)` call, or a name declared as one. */
    private fun isColorState(expression: KtExpression?): Boolean =
        when (val target = withoutThis(expression)) {
            is KtCallExpression -> calleeName(target) in COLOR_STATE_FACTORIES
            is KtDotQualifiedExpression -> isQualifiedColorStateFactory(target)
            is KtNameReferenceExpression -> everyDeclaration(target, colorStateNames, ::isColorStateDeclaration)
            else -> false
        }

    /** `androidx.compose.animation.animateColorAsState(…)`, the factory spelled without an import. */
    private fun isQualifiedColorStateFactory(expression: KtDotQualifiedExpression): Boolean {
        val call = expression.selectorExpression as? KtCallExpression ?: return false
        return calleeName(call) in COLOR_STATE_FACTORIES &&
            qualifiedName(expression.receiverExpression) == COLOR_STATE_FACTORY_PACKAGE
    }

    /** `this.accent` without a label reads as `accent`; anything else is returned as it is. */
    private fun withoutThis(expression: KtExpression?): KtExpression? {
        if (expression !is KtDotQualifiedExpression) return expression
        val receiver = expression.receiverExpression as? KtThisExpression ?: return expression
        if (receiver.getLabelName() != null) return expression
        return expression.selectorExpression as? KtNameReferenceExpression ?: expression
    }

    private fun isColorDeclaration(declaration: KtNamedDeclaration): Boolean = when {
        declaration !is KtProperty && declaration !is KtParameter -> false
        isColorType(declaredType(declaration)) -> true
        declaration is KtProperty && declaration.hasDelegate() -> isColorState(declaration.delegateExpression)
        declaration is KtProperty -> isColor(declaration.initializer)
        else -> false
    }

    private fun isColorStateDeclaration(declaration: KtNamedDeclaration): Boolean = when {
        declaration !is KtProperty && declaration !is KtParameter -> false
        isColorStateType(declaredType(declaration)) -> true
        declaration is KtProperty && !declaration.hasDelegate() -> isColorState(declaration.initializer)
        else -> false
    }

    private fun everyDeclaration(
        reference: KtNameReferenceExpression,
        resolved: MutableMap<KtNamedDeclaration, Boolean>,
        test: (KtNamedDeclaration) -> Boolean,
    ): Boolean {
        val name = reference.getReferencedName()
        val found = if (reference.parent.let { it is KtDotQualifiedExpression && it.selectorExpression == reference }) {
            names.declaredMember(name, reference)
        } else {
            names.declared(name, reference)
        }
        return found.isNotEmpty() && found.all { declaration ->
            resolved[declaration] ?: run {
                resolved[declaration] = false // in progress: a cycle back to this declaration resolves to false
                test(declaration).also { resolved[declaration] = it }
            }
        }
    }

    private fun declaredType(declaration: KtNamedDeclaration): KtTypeReference? =
        (declaration as? KtCallableDeclaration)?.typeReference

    /** `Color` or `Color?`, bare or fully qualified. */
    private fun isColorType(type: KtTypeReference?): Boolean = typeName(userType(type)) in COLOR_TYPE_NAMES

    /** `State<Color>`, `MutableState<Color?>` and their fully qualified spellings. */
    private fun isColorStateType(type: KtTypeReference?): Boolean {
        val holder = userType(type) ?: return false
        if (typeName(holder) !in STATE_TYPE_NAMES) return false
        val argument = holder.typeArguments.singleOrNull() ?: return false
        return argument.projectionKind == KtProjectionKind.NONE && isColorType(argument.typeReference)
    }

    /** The named type a reference spells, nullable or not; null for function types and for incomplete code. */
    private fun userType(type: KtTypeReference?): KtUserType? {
        var element = type?.typeElement
        while (element is KtNullableType) element = element.innerType
        return element as? KtUserType
    }

    /** The dotted name of [type] without its type arguments, read from the PSI so comments and spaces don't count. */
    private fun typeName(type: KtUserType?): String? {
        val parts = generateSequence(type) { it.qualifier }.map { it.referencedName }.toList()
        return if (parts.isEmpty() || null in parts) null else parts.asReversed().joinToString(".")
    }
}
