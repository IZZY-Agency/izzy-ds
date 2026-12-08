package agency.izzy.ds.rules

// Names the rules match on. They are Compose API names, compared with backticks removed.

// ---- DsRawValue ----

/** Unit extension properties that turn a number into a design value: `13.dp`, `14.sp`, `1.5.em`. */
val RAW_UNIT_PROPERTIES = setOf("dp", "sp", "em")

/**
 * Constructors that build a design value from raw parts, each with its Compose package. One that builds a zero value
 * is neutral: `Dp(0f)`.
 */
val CONSTRUCTOR_PACKAGES = mapOf(
    "Dp" to "androidx.compose.ui.unit",
    "TextUnit" to "androidx.compose.ui.unit",
    "Color" to "androidx.compose.ui.graphics",
    "FontWeight" to "androidx.compose.ui.text.font",
    "FontFamily" to "androidx.compose.ui.text.font",
    "TextStyle" to "androidx.compose.ui.text",
    "SpanStyle" to "androidx.compose.ui.text",
    "CubicBezierEasing" to "androidx.compose.animation.core",
)

/** The names of [CONSTRUCTOR_PACKAGES]. */
val RAW_VALUE_CONSTRUCTORS: Set<String> = CONSTRUCTOR_PACKAGES.keys

/** Compose's `Color`: an import of any other `Color` makes a bare `Color(…)` not this one. */
const val COMPOSE_COLOR = "androidx.compose.ui.graphics.Color"

/**
 * Constructor parameters that carry no amount, as (position, name), so a zero construction may set them to anything:
 * `TextUnit(0f, TextUnitType.Sp)`, `Color(0f, 0f, 0f, 0f, ColorSpaces.Srgb)`.
 */
val CONSTRUCTOR_UNIT_PARAMETERS = mapOf(
    "TextUnit" to listOf(1 to "type"),
    "Color" to listOf(4 to "colorSpace"),
)

/**
 * A parameter, as (position, name), that a several-argument construction must set to be zero. `Color(r, g, b)`
 * defaults `alpha` to opaque, so `Color(0f, 0f, 0f)` is black; `Color(0f, 0f, 0f, 0f)` and `Color(0)` are zero.
 */
val CONSTRUCTOR_ZERO_REQUIRES = mapOf("Color" to (3 to "alpha"))

/** Owners of named design values (`Color.Red`, `FontWeight.Bold`), each with the members that stay neutral. */
val NAMED_VALUE_OWNERS = mapOf(
    "Color" to setOf("Transparent", "Unspecified"),
    "FontWeight" to emptySet(),
    "FontFamily" to emptySet(),
)

/**
 * The packages of each owner, so a fully qualified `androidx.compose.ui.graphics.Color.Red` is read as `Color.Red`.
 * `android.graphics.Color` (ARGB ints) is a `Color` owner too: `android.graphics.Color.BLACK` is a raw colour.
 */
val VALUE_OWNER_PACKAGES = mapOf(
    "Color" to setOf("androidx.compose.ui.graphics", "android.graphics"),
    "FontWeight" to setOf("androidx.compose.ui.text.font"),
    "FontFamily" to setOf("androidx.compose.ui.text.font"),
)

/** `android.graphics.Color`: fully qualified, or imported without an alias, which makes a bare `Color` this one. */
const val ANDROID_COLOR = "android.graphics.Color"

/**
 * `android.graphics.Color` members that are zero (ARGB 0) and so neutral, as in the standard
 * `enableEdgeToEdge(SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT))`. Its other constants stay raw.
 */
val ANDROID_COLOR_NEUTRAL = setOf("TRANSPARENT")

/** Factory functions on an owner that build a value from raw parts: `Color.hsv(…)`, `Color.hsl(…)`. */
val RAW_VALUE_FACTORIES = mapOf("Color" to setOf("hsv", "hsl"))

/**
 * The most segments a dotted name the rules read may have. The longest owner path is
 * `androidx.compose.ui.text.font.FontWeight.Companion` (7); colour tokens (`DsColor.group.name`) are shorter.
 */
const val MAX_NAME_SEGMENTS = 12

/** An owner's companion object: `Color.Companion.Red` is `Color.Red`, and `Color.Companion` alone is no value. */
const val COMPANION = "Companion"

/** Calls whose numeric-literal arguments are raw values: `RoundedCornerShape(50)`, `tween(300)`. */
val LITERAL_ARGUMENT_CALLS = setOf("RoundedCornerShape", "CutCornerShape", "tween", "spring", "snap")

/** The builder call whose lambda sets timings by assignment: `keyframes { durationMillis = 450 }`. */
const val KEYFRAMES_CALL = "keyframes"

/** The timing properties assigned inside a [KEYFRAMES_CALL] lambda. */
val KEYFRAMES_TIMING_PROPERTIES = setOf("durationMillis", "delayMillis")

/**
 * Colour channels that `.copy(…)` must not set to a literal, in `Color.copy`'s parameter order. A named channel is
 * flagged on any receiver; a positional argument maps by index (`c.copy(0.5f)` is `alpha`), but only on a receiver
 * that is syntactically a colour (the colour sources below), because `Offset.copy(4f)` is not a colour.
 */
val COPY_CHANNEL_PARAMETERS = listOf("alpha", "red", "green", "blue")

/** The colour owner: `Color(…)` and `Color.*` are colour sources. */
const val COLOR_OWNER = "Color"

/** Colour token owners, the first part of a colour source such as `DsColor.textDefault` or `DsBrandColor.accent`. */
val COLOR_TOKEN_OWNER = Regex("Ds\\w*Color")

/** Dotted prefixes of colour sources: `MaterialTheme.colorScheme.primary`. */
val COLOR_SOURCE_PREFIXES = listOf("MaterialTheme.colorScheme.")

/** Dotted names that are colour sources by themselves. */
val COLOR_SOURCE_NAMES = setOf("LocalContentColor.current")

/** Declared types that make a parameter or property a colour source: `tint: Color`, `tint: Color?`. */
val COLOR_TYPE_NAMES = setOf("Color", "androidx.compose.ui.graphics.Color")

/** State holders whose `.value` is their type argument: `state: State<Color>` makes `state.value` a colour. */
val STATE_TYPE_NAMES = setOf(
    "State", "MutableState", "androidx.compose.runtime.State", "androidx.compose.runtime.MutableState",
)

/** Calls that return a `State<Color>`: `val c by animateColorAsState(…)`, `animateColorAsState(…).value`. */
val COLOR_STATE_FACTORIES = setOf("animateColorAsState")

/** The package of [COLOR_STATE_FACTORIES], for a call spelled with its full name. */
const val COLOR_STATE_FACTORY_PACKAGE = "androidx.compose.animation"

/** The member that reads a state holder. */
const val STATE_VALUE = "value"
