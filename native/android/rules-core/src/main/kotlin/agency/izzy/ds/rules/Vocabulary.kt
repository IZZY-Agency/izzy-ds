package agency.izzy.ds.rules

// Names the rules match on. They are Compose API names, compared with backticks removed.

// ---- DsRawValue ----

/** Unit extension properties that turn a number into a design value: `13.dp`, `14.sp`, `1.5.em`. */
val RAW_UNIT_PROPERTIES = setOf("dp", "sp", "em")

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

/** The package of each owner, so a fully qualified `androidx.compose.ui.graphics.Color.Red` is read as `Color.Red`. */
val VALUE_OWNER_PACKAGES = mapOf(
    "Color" to "androidx.compose.ui.graphics",
    "FontWeight" to "androidx.compose.ui.text.font",
    "FontFamily" to "androidx.compose.ui.text.font",
)

/** Factory functions on an owner that build a value from raw parts: `Color.hsv(…)`, `Color.hsl(…)`. */
val RAW_VALUE_FACTORIES = mapOf("Color" to setOf("hsv", "hsl"))

/** An owner's companion object: `Color.Companion.Red` is `Color.Red`, and `Color.Companion` alone is no value. */
const val COMPANION = "Companion"

/** Calls whose numeric-literal arguments are raw values: `RoundedCornerShape(50)`, `tween(300)`. */
val LITERAL_ARGUMENT_CALLS = setOf("RoundedCornerShape", "CutCornerShape", "tween", "spring", "snap")

/** The builder call whose lambda sets timings by assignment: `keyframes { durationMillis = 450 }`. */
const val KEYFRAMES_CALL = "keyframes"

/** The timing properties assigned inside a [KEYFRAMES_CALL] lambda. */
val KEYFRAMES_TIMING_PROPERTIES = setOf("durationMillis", "delayMillis")

/**
 * Colour channels that `.copy(…)` must not set to a literal, in `Color.copy`'s parameter order, so a positional
 * argument maps by index: `c.copy(alpha = 0.5f)` and `c.copy(0.5f)` are the same.
 */
val COPY_CHANNEL_PARAMETERS = listOf("alpha", "red", "green", "blue")
