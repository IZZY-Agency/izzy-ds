package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.psi.KtConstructor
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtScript

/** Rule ids, shared by every detekt engine; SARIF reports them as `detekt.IzzyDs.<id>`. */
object RuleIds {
    const val TOKEN_USE = "DsTokenUse"
    const val RAW_VALUE = "DsRawValue"
    const val HARDCODED_TEXT = "DsHardcodedText"
    const val UNPARSABLE = "DsUnparsableSource"
}

/**
 * One rule hit. [element] is what the engine wrapper reports; [symbol] and [snippet] travel in the message suffix
 * (see [izzyMessage]) and give the finding its baseline identity.
 */
data class Violation(
    val ruleId: String,
    val element: PsiElement,
    val message: String,
    val symbol: String?,
    val snippet: String,
) {
    companion object {
        /** A violation at [element], with its enclosing symbol and its raw text as the snippet. */
        fun at(ruleId: String, element: PsiElement, message: String): Violation =
            Violation(ruleId, element, message, enclosingSymbol(element), element.text)
    }
}

/**
 * The names of the named declarations enclosing [element], outermost first and joined with `.` (`Outer.inner`),
 * or null when no named declaration encloses it (file level). Names are unquoted: `` `is` `` gives `is`.
 * Lambdas, constructors (named after their class) and scripts add nothing: `class A(val d: Dp = 1.dp)` gives `A.d`.
 */
fun enclosingSymbol(element: PsiElement): String? {
    val names = generateSequence(element.parent) { it.parent }
        .takeWhile { it !is KtFile }
        .filter { it is KtNamedDeclaration && it !is KtScript && it !is KtFunctionLiteral && it !is KtConstructor<*> }
        .mapNotNull { (it as KtNamedDeclaration).name }
        .toList()
    return if (names.isEmpty()) null else names.asReversed().joinToString(".")
}
