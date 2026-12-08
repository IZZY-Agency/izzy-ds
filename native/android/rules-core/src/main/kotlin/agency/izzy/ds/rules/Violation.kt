package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement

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
        fun at(ruleId: String, element: PsiElement, message: String, objects: ObjectLabels = ObjectLabels()): Violation =
            Violation(ruleId, element, message, enclosingSymbol(element, objects), element.text)
    }
}
