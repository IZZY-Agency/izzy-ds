package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtThisExpression

/**
 * Decides from syntax alone whether an expression is a colour, for `DsRawValue`'s positional `copy(…)` rule.
 * [declarations] are the file's named declarations by name; a name is a colour only when every one of its same-file
 * declarations is, so a same-named `Offset` parameter elsewhere in the file keeps it out (cycle-safe).
 *
 * Colour sources: a `Color(…)` constructor or `Color.*` member (bare, through `Companion` or fully qualified); a
 * `Ds…Color.*` token; `MaterialTheme.colorScheme.*`; `LocalContentColor.current`; `<state>.value` of a
 * `State<Color>`; and a parameter or property declared `: Color` (`Color?`, fully qualified), delegated
 * `by animateColorAsState(…)`, or initialised with a colour source. An unlabelled `this.<name>` reads as `<name>`.
 */
internal class ColorSources(private val declarations: Map<String, List<KtNamedDeclaration>>) {
    fun isColor(expression: KtExpression?, visited: Set<String> = emptySet()): Boolean =
        when (val target = withoutThis(expression)) {
            is KtCallExpression -> calleeName(target) == COLOR_OWNER
            is KtNameReferenceExpression -> everyDeclaration(target, visited, ::isColorDeclaration)
            is KtDotQualifiedExpression -> isQualifiedColor(target, visited)
            else -> false
        }

    private fun isQualifiedColor(expression: KtDotQualifiedExpression, visited: Set<String>): Boolean {
        val receiver = expression.receiverExpression
        val selector = expression.selectorExpression
        if (selector is KtCallExpression && calleeName(selector) == COLOR_OWNER) {
            return qualifiedName(receiver) in VALUE_OWNER_PACKAGES[COLOR_OWNER].orEmpty()
        }
        if (valueOwner(receiver) == COLOR_OWNER) return true
        if (selector is KtNameReferenceExpression && selector.getReferencedName() == STATE_VALUE &&
            isColorState(receiver, visited)
        ) {
            return true
        }
        val name = qualifiedName(expression) ?: return false
        return COLOR_TOKEN_OWNER.matches(name.substringBefore('.')) ||
            COLOR_SOURCE_PREFIXES.any { name.startsWith(it) } ||
            name in COLOR_SOURCE_NAMES
    }

    /** A `State<Color>`: an `animateColorAsState(…)` call, or a name declared as one. */
    private fun isColorState(expression: KtExpression?, visited: Set<String>): Boolean =
        when (val target = withoutThis(expression)) {
            is KtCallExpression -> calleeName(target) in COLOR_STATE_FACTORIES
            is KtNameReferenceExpression -> everyDeclaration(target, visited, ::isColorStateDeclaration)
            else -> false
        }

    /** `this.accent` without a label reads as `accent`; anything else is returned as it is. */
    private fun withoutThis(expression: KtExpression?): KtExpression? {
        if (expression !is KtDotQualifiedExpression) return expression
        val receiver = expression.receiverExpression as? KtThisExpression ?: return expression
        if (receiver.getLabelName() != null) return expression
        return expression.selectorExpression as? KtNameReferenceExpression ?: expression
    }

    private fun isColorDeclaration(declaration: KtNamedDeclaration, visited: Set<String>): Boolean = when {
        declaration !is KtProperty && declaration !is KtParameter -> false
        declaredType(declaration) in COLOR_TYPE_NAMES -> true
        declaration is KtProperty && declaration.hasDelegate() -> isColorState(declaration.delegateExpression, visited)
        declaration is KtProperty -> isColor(declaration.initializer, visited)
        else -> false
    }

    private fun isColorStateDeclaration(declaration: KtNamedDeclaration, visited: Set<String>): Boolean = when {
        declaration !is KtProperty && declaration !is KtParameter -> false
        isColorStateType(declaredType(declaration)) -> true
        declaration is KtProperty && !declaration.hasDelegate() -> isColorState(declaration.initializer, visited)
        else -> false
    }

    private fun everyDeclaration(
        reference: KtNameReferenceExpression,
        visited: Set<String>,
        test: (KtNamedDeclaration, Set<String>) -> Boolean,
    ): Boolean {
        val name = reference.getReferencedName()
        if (name in visited) return false
        val found = declarations[name].orEmpty()
        return found.isNotEmpty() && found.all { test(it, visited + name) }
    }

    /** The declared type without whitespace or a trailing `?`: `Color`, `State<Color>`; null when undeclared. */
    private fun declaredType(declaration: KtNamedDeclaration): String? =
        (declaration as? KtCallableDeclaration)?.typeReference?.text?.filterNot { it.isWhitespace() }?.removeSuffix("?")

    /** `State<Color>`, `MutableState<Color?>` and their fully qualified spellings. */
    private fun isColorStateType(type: String?): Boolean {
        if (type == null || !type.endsWith(">")) return false
        val holder = type.substringBefore('<')
        val argument = type.substring(holder.length + 1, type.length - 1).removeSuffix("?")
        return holder in STATE_TYPE_NAMES && argument in COLOR_TYPE_NAMES
    }
}
