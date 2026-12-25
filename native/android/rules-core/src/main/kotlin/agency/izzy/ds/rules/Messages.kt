package agency.izzy.ds.rules

private const val UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._~-"
private const val HEX = "0123456789ABCDEF"
private val WHITESPACE = Regex("\\s+")

/**
 * [text] plus the suffix the TypeScript adapter decodes: `<text> [izzy-ds:symbol=<pct>;snippet=<pct>]`.
 * Values are UTF-8 with every byte outside `[A-Za-z0-9._~-]` percent-encoded (upper-case hex). A null [symbol]
 * (file level) leaves its field out: `<text> [izzy-ds:snippet=<pct>]`.
 */
fun izzyMessage(text: String, symbol: String?, snippet: String): String {
    val fields = listOfNotNull(symbol?.let { "symbol=" + percentEncode(it) }, "snippet=" + percentEncode(snippet))
    return "$text [izzy-ds:${fields.joinToString(";")}]"
}

private fun percentEncode(value: String): String = buildString {
    for (byte in value.encodeToByteArray()) {
        val code = byte.toInt() and 0xFF
        if (code < 0x80 && code.toChar() in UNRESERVED) {
            append(code.toChar())
        } else {
            append('%').append(HEX[code shr 4]).append(HEX[code and 0xF])
        }
    }
}

/** `DsRawValue`: [text] is the offending source, shown on one line. */
fun rawValueMessage(text: String): String =
    "Use a registry token instead of the raw value '${text.trim().replace(WHITESPACE, " ")}'"

/** `DsTokenUse`: [parameter] is what the value sets (a named argument, else the call), [text] the value found. */
fun tokenUseMessage(parameter: String, text: String): String =
    "Use a registry token for '$parameter' (found '${text.trim().replace(WHITESPACE, " ")}')"

/** `DsRawValue` on a number of pixels that [parameter] is set to at [position]: a token is a `Dp`, so the message says how it gets there. */
internal fun rawPixelMessage(position: Position, parameter: String, text: String): String {
    val shown = text.trim().replace(WHITESPACE, " ")
    return if (position == Position.STROKE) "Use a registry token through toPx(), or Stroke.HairlineWidth, instead of the raw stroke width '$shown'"
    else "Use a registry token instead of the raw inset '$shown' for '$parameter'$INSET_FORMS"
}

/** The sides of one `WindowInsets(…)` are all pixels or all `Dp`, so a token beside a side in pixels is converted. */
private const val INSET_FORMS = ": <token>.roundToPx() where the other sides are pixels, or <token> where every side is a Dp"

/** `DsTokenUse` on a side of a `WindowInsets(…)`, as [tokenUseMessage]. */
fun insetUseMessage(parameter: String, text: String): String = tokenUseMessage(parameter, text) + INSET_FORMS

/** `DsTokenUse` on a stroke's width, as [tokenUseMessage]. */
fun strokeUseMessage(parameter: String, text: String): String =
    "Use a registry token through toPx(), or Stroke.HairlineWidth, for '$parameter' (found '${text.trim().replace(WHITESPACE, " ")}')"

/** `DsHardcodedText`: [text] is the literal as written, shown on one line. */
fun hardcodedTextMessage(text: String): String =
    "Use a string resource instead of the hard-coded text '${text.trim().replace(WHITESPACE, " ")}'"

/** `DsUnparsableSource`: [errorDescription] is the parser's own message. */
fun unparsableMessage(errorDescription: String): String =
    "This detekt engine's Kotlin parser cannot read this file ($errorDescription), so its rules did not run"
