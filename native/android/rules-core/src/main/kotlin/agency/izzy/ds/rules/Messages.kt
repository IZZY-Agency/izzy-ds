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

/**
 * `DsTokenUse` on a name of the token owners that the registry does not have: [parameter] is what the value sets (a named
 * argument, else the call), [text] the value found.
 */
fun tokenUseMessage(parameter: String, text: String): String =
    "Use a registry token for '$parameter' (found '${text.trim().replace(WHITESPACE, " ")}')"

/** [tokenUseMessage] for a value at [position]: where pixels are taken, with what a token looks like there. */
internal fun tokenUseMessage(position: Position, parameter: String, text: String): String = when (position) {
    Position.STROKE -> "Use a registry token through toPx(), or Stroke.HairlineWidth, for '$parameter' (found '${text.trim().replace(WHITESPACE, " ")}')"
    Position.INSET -> tokenUseMessage(parameter, text) + ": $INSET_FORMS"
    else -> tokenUseMessage(parameter, text)
}

/**
 * `DsTokenUse` on a value the rule cannot follow, which may be right: it reads one file without types. The message says so,
 * [write] is what a token looks like at the position, and the exception is the one the adapter reads a reason from.
 */
private fun notFollowedMessage(parameter: String, text: String, write: String): String =
    "Cannot tell that '${text.trim().replace(WHITESPACE, " ")}' is a registry token for '$parameter': the rule reads this file " +
        "alone and does not see what it is. Write $write; if the value is right, say why: // izzy-ds: <reason> on the line " +
        "above @Suppress(\"${RuleIds.TOKEN_USE}\")"

/** [notFollowedMessage] for a value at [position]. */
internal fun unknownValueMessage(position: Position, parameter: String, text: String): String =
    notFollowedMessage(
        parameter, text,
        when (position) {
            Position.STROKE -> "a token through toPx(), or Stroke.HairlineWidth"
            Position.INSET -> INSET_FORMS
            else -> "the token here"
        },
    )

/** `DsRawValue` on a number of pixels that [parameter] is set to at [position]: a token is a `Dp`, so the message says how it gets there. */
internal fun rawPixelMessage(position: Position, parameter: String, text: String): String {
    val shown = text.trim().replace(WHITESPACE, " ")
    return if (position == Position.STROKE) "Use a registry token through toPx(), or Stroke.HairlineWidth, instead of the raw stroke width '$shown'"
    else "Use a registry token instead of the raw inset '$shown' for '$parameter': $INSET_FORMS"
}

/** `WindowInsets(…)` takes its sides in pixels, which a token becomes in a `Density`, or as `Dp`. */
private const val INSET_FORMS = "<token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload"

/** `DsHardcodedText`: [text] is the literal as written, shown on one line. */
fun hardcodedTextMessage(text: String): String =
    "Use a string resource instead of the hard-coded text '${text.trim().replace(WHITESPACE, " ")}'"

/** `DsUnparsableSource`: [errorDescription] is the parser's own message. */
fun unparsableMessage(errorDescription: String): String =
    "This detekt engine's Kotlin parser cannot read this file ($errorDescription), so its rules did not run"
