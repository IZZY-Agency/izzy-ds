package agency.izzy.ds.rules

// Names the rules match on. They are Compose API names, compared with backticks removed.

// ---- DsRawValue ----

/** Unit extension properties that turn a number into a design value: `13.dp`, `14.sp`, `1.5.em`. */
val RAW_UNIT_PROPERTIES = setOf("dp", "sp", "em")

/** The literal receivers that make a unit property neutral: `0.dp`, `0f.sp`, `0.0.em`. */
val NEUTRAL_UNIT_RECEIVERS = setOf("0", "0f", "0.0")

/** Constructors that build a design value from raw parts. */
val RAW_VALUE_CONSTRUCTORS = setOf(
    "Dp", "TextUnit", "Color", "FontWeight", "FontFamily", "TextStyle", "SpanStyle", "CubicBezierEasing",
)

/** Owners of named design values (`Color.Red`, `FontWeight.Bold`), each with the members that stay neutral. */
val NAMED_VALUE_OWNERS = mapOf(
    "Color" to setOf("Transparent", "Unspecified"),
    "FontWeight" to emptySet(),
    "FontFamily" to emptySet(),
)

/** Calls whose numeric-literal arguments are raw values: `RoundedCornerShape(50)`, `tween(300)`. */
val LITERAL_ARGUMENT_CALLS = setOf("RoundedCornerShape", "CutCornerShape", "tween", "spring", "snap")

/** The builder call whose lambda sets timings by assignment: `keyframes { durationMillis = 450 }`. */
const val KEYFRAMES_CALL = "keyframes"

/** The timing properties assigned inside a [KEYFRAMES_CALL] lambda. */
val KEYFRAMES_TIMING_PROPERTIES = setOf("durationMillis", "delayMillis")

/** Colour channels that `.copy(…)` must not set to a literal: `c.copy(alpha = 0.5f)`. */
val COPY_CHANNEL_PARAMETERS = setOf("alpha", "red", "green", "blue")
