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

/** Calls whose numeric-literal arguments are raw values: `tween(300)`. */
val LITERAL_ARGUMENT_CALLS = setOf("tween", "spring", "snap")

/**
 * Compose's corner shapes and the size of one corner, by the package they are in. Every number an argument can be is a
 * raw value: `RoundedCornerShape(50)`, `CornerSize(if (large) 50 else 25)`.
 */
const val SHAPE_PACKAGE = "androidx.compose.foundation.shape"
val SHAPE_CONSTRUCTORS = setOf(
    "RoundedCornerShape", "CutCornerShape", "AbsoluteRoundedCornerShape", "AbsoluteCutCornerShape", "CornerSize",
)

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

// ---- DsTokenUse ----

/** `Modifier` members whose every argument must be a token, on a chain that starts at `Modifier` or `modifier`. */
val MODIFIER_CALLS = setOf(
    "padding", "absolutePadding", "paddingFromBaseline", "size", "requiredSize", "sizeIn", "requiredSizeIn",
    "width", "requiredWidth", "widthIn", "requiredWidthIn", "height", "requiredHeight", "heightIn",
    "requiredHeightIn", "defaultMinSize", "offset", "absoluteOffset", "background", "border", "clip", "shadow",
)

/** The [MODIFIER_CALLS] that take a colour, a line, a shape or an elevation; the others take spacing. */
val DECORATION_CALLS = setOf("background", "border", "clip", "shadow")

/** Compose's `Modifier`, as (package, name): a bare `Modifier` in a file that imports another one is that one. */
val COMPOSE_MODIFIER = "androidx.compose.ui" to "Modifier"

/** The conventional name of a composable's modifier parameter, a chain root like `Modifier`. */
const val MODIFIER_PARAMETER = "modifier"

/**
 * Calls that build a design value from their arguments, as name → (package, owner path): every argument must be
 * allowed, and one whose arguments all are is allowed itself (`shape = RoundedCornerShape(DsRadius.control)`).
 */
val VALUE_CALLS = mapOf(
    "PaddingValues" to ("androidx.compose.foundation.layout" to "PaddingValues"),
    "BorderStroke" to ("androidx.compose.foundation" to "BorderStroke"),
) + SHAPE_CONSTRUCTORS.associateWith { SHAPE_PACKAGE to it }

/**
 * `GenericShape { … }`: a shape drawn by code. Its builder works in pixels from the size it is given, so it is no
 * design value to judge; what is written inside is judged as code is anywhere.
 */
val GENERIC_SHAPE = SHAPE_PACKAGE to "GenericShape"

/** The interface a project's own shape implements, and the types a shape function may declare. */
val SHAPE_TYPES = SHAPE_CONSTRUCTORS.minus("CornerSize").plus(setOf("CornerBasedShape", "GenericShape")).associateWith { SHAPE_PACKAGE } +
    ("Shape" to "androidx.compose.ui.graphics")

/** The one value call that takes spacing, and the one named argument. */
const val PADDING_VALUES = "PaddingValues"
const val CONTENT_PADDING = "contentPadding"

/** `Arrangement.spacedBy(…)` and `Arrangement.Absolute.spacedBy(…)`, value calls on an owner. */
const val SPACED_BY = "spacedBy"
const val ARRANGEMENT_PACKAGE = "androidx.compose.foundation.layout"
val SPACED_BY_OWNERS = setOf("Arrangement", "Arrangement.Absolute")

/** Named arguments that must be a token on any call. `*Defaults.*Colors(…)` adds its `*Color` parameters. */
val CONSTRAINED_PARAMETERS = setOf(
    "color", "contentColor", "containerColor", "backgroundColor", "fontSize", "fontFamily", "fontWeight",
    "letterSpacing", "lineHeight", "style", "textStyle", "shape", "elevation", "tonalElevation", "shadowElevation",
    "contentPadding", "thickness",
)

/**
 * `style` is a text style, except in a `DrawScope` draw call (`drawRect(style = Stroke(w))`), where it is a
 * `DrawStyle`: Compose's `Stroke(…)` or `Fill`. No token can be one, so a `style` holding one is no site.
 */
const val STYLE_PARAMETER = "style"
const val DRAW_STYLE_PACKAGE = "androidx.compose.ui.graphics.drawscope"
const val DRAW_STROKE = "Stroke"
const val DRAW_FILL = "Fill"

/**
 * The widths of a drawn line, which are pixels: `Stroke(width = …)`, and the `strokeWidth` of the two calls of
 * `DrawScope` that take one, their fourth parameter.
 */
const val STROKE_WIDTH_PROPERTY = "width"
const val DRAW_POINTS = "drawPoints"
val STROKE_DRAW_CALLS = setOf("drawLine", DRAW_POINTS)
const val STROKE_WIDTH = "strokeWidth"
const val STROKE_WIDTH_INDEX = 3

/**
 * The calls whose lambda draws, so its receiver has the drawing's size; the lambda of any other function may draw too.
 */
val DRAWING_CALLS = setOf("Canvas", "drawBehind", "drawWithContent", "drawWithCache", "onDrawBehind", "onDrawWithContent")

/** Receivers with a `size` of their own, by the simple name of their type. */
val SIZED_TYPES = setOf(
    "LayoutCoordinates", "Collection", "List", "Set", "Map", "MutableCollection", "MutableList", "MutableSet", "MutableMap",
    "SnapshotStateList", "SnapshotStateMap", "ArrayList", "FloatArray", "IntArray", "Array",
)

/** The types that tell `DrawScope`'s unnamed arguments from another `drawLine`'s, as (package, name). */
val OFFSET = GEOMETRY_PACKAGE to "Offset"
val POINT_MODE = "androidx.compose.ui.graphics" to "PointMode"

/** What a `DrawScope` tells of its own size, and the types that are one. */
const val DRAW_SIZE = "size"
const val DRAW_CENTER = "center"
val DRAW_GEOMETRY = setOf(DRAW_SIZE, DRAW_CENTER)
const val DRAW_CONTEXT = "drawContext"
val DRAW_SCOPE_TYPES = setOf("DrawScope", "ContentDrawScope", "CacheDrawScope")

/** The components of the sizes and points a file builds, in the order of their constructors and destructuring. */
val COMPONENTS = mapOf("Size" to listOf("width", "height"), "Offset" to listOf("x", "y"))
const val GEOMETRY_PACKAGE = "androidx.compose.ui.geometry"

/** What is read bare from a size or a point in `size.run { … }`. */
val GEOMETRY_MEMBERS = COMPONENTS.values.flatten().toSet() + setOf("minDimension", "maxDimension", DRAW_CENTER)

/** The owner of a generated token (`DsBorder`), for the rule that has no registry. */
val TOKEN_OWNER = Regex("Ds[A-Z]\\w*")

/**
 * The most expressions a rule visits for one judged value. Each is visited once, so only a value of a length nobody
 * writes comes near; one that is longer is an unknown value.
 */
const val MAX_SITE_EXPRESSIONS = 50_000

/** What a `Density` multiplies an amount by, and the types that are one or hold one. */
val DENSITY_MEMBERS = setOf("density", "fontScale")
val LOCAL_DENSITY = "androidx.compose.ui.platform" to "LocalDensity"
val DENSITY_TYPES = DRAW_SCOPE_TYPES + setOf("Density", "DisplayMetrics", "Configuration")

/** `Density`'s conversions of a `Dp` to pixels, by name: the project's own say the same. */
val TO_PIXELS = setOf("toPx", "roundToPx")

/** Calls without arguments that keep an amount of pixels what it is. */
val PIXEL_CONVERSIONS = TO_PIXELS + setOf("toInt", "toFloat", "roundToInt")

/** Top-level functions that give pixels from the pixels they take, each with the packages it is in. */
val PIXEL_FUNCTIONS = listOf("max", "min", "ceil", "floor", "round", "abs", "hypot", "sqrt").associateWith { listOf("kotlin.math") } +
    mapOf(
        "max" to listOf("kotlin.math", "androidx.compose.ui.unit"), "min" to listOf("kotlin.math", "androidx.compose.ui.unit"),
        "maxOf" to listOf("kotlin.comparisons"), "minOf" to listOf("kotlin.comparisons"),
        "Size" to listOf(GEOMETRY_PACKAGE), "Offset" to listOf(GEOMETRY_PACKAGE),
    )

/** `lerp(start, stop, fraction)`, for a `Float`, and the parameter that is no amount, as (position, name). */
val LERP = "androidx.compose.ui.util" to "lerp"
val LERP_FRACTION = 2 to "fraction"

/** The functions whose bounds hold a width up, each with the one argument that does; null where every one can. */
val FLOORS: Map<String, Pair<Int, String>?> = mapOf(
    "max" to null, "maxOf" to null, "coerceAtLeast" to (0 to "minimumValue"), "coerceIn" to (0 to "minimumValue"),
)

/** A Material component-defaults owner (`ButtonDefaults`, `CardDefaults`), matched on a name segment. */
val DEFAULTS_OWNER = Regex("[A-Z]\\w*Defaults")

/** The suffixes of `*Defaults.*Colors(…)` and of its `*Color` parameters. */
const val COLORS_SUFFIX = "Colors"
const val COLOR_SUFFIX = "Color"

/** Values that carry no design amount, each with the package of its owner. */
val NEUTRAL_VALUES = mapOf(
    "Dp.Unspecified" to "androidx.compose.ui.unit",
    "Dp.Hairline" to "androidx.compose.ui.unit",
    "Stroke.HairlineWidth" to DRAW_STYLE_PACKAGE,
    "Color.Transparent" to "androidx.compose.ui.graphics",
    "Color.Unspecified" to "androidx.compose.ui.graphics",
    "TextUnit.Unspecified" to "androidx.compose.ui.unit",
    "CircleShape" to "androidx.compose.foundation.shape",
    "RectangleShape" to "androidx.compose.ui.graphics",
    "ZeroCornerSize" to "androidx.compose.foundation.shape",
    "TextStyle.Default" to "androidx.compose.ui.text",
    "IntrinsicSize.Min" to "androidx.compose.foundation.layout",
    "IntrinsicSize.Max" to "androidx.compose.foundation.layout",
)

/** A CompositionLocal read, `LocalContentColor.current`: a runtime value the theme provides, like a parameter. */
val COMPOSITION_LOCAL = Regex("Local[A-Z]\\w*")
const val COMPOSITION_LOCAL_VALUE = "current"

/** System window insets, `WindowInsets.systemBars.asPaddingValues()`: runtime values, like a parameter. */
const val WINDOW_INSETS = "WindowInsets"
const val WINDOW_INSETS_PACKAGE = "androidx.compose.foundation.layout"

/** The sides of `WindowInsets(…)`, in the order of its parameters. */
val INSET_SIDES = listOf("left", "top", "right", "bottom")

/** AndroidX's own insets, whose sides are pixels, and the members that read them. */
val COMPAT_INSETS = "androidx.core.view" to "WindowInsetsCompat"
val COMPAT_READS = setOf("getInsets", "getInsetsIgnoringVisibility")

/** The types an inset is read from, by their names in [WINDOW_INSETS_PACKAGE]. */
val WINDOW_INSETS_TYPES = setOf(WINDOW_INSETS, "MutableWindowInsets")
val PADDING_VALUES_TYPES = setOf(PADDING_VALUES, "$PADDING_VALUES.Absolute")

/**
 * The reads of a `PaddingValues`, each with its number of arguments. They are the interface's members, except
 * [PADDING_READ_EXTENSIONS], which are imported.
 */
val PADDING_READS = mapOf(
    "calculateTopPadding" to 0, "calculateBottomPadding" to 0, "calculateLeftPadding" to 1,
    "calculateRightPadding" to 1, "calculateStartPadding" to 1, "calculateEndPadding" to 1,
)
val PADDING_READ_EXTENSIONS = setOf("calculateStartPadding", "calculateEndPadding")

/**
 * A `WindowInsets` gives a `Dp` in two ways: as `PaddingValues` (`asPaddingValues()`, `asPaddingValues(density)`), or
 * by its members, which are pixels (each with its number of arguments), through `Density.toDp()`.
 */
const val AS_PADDING_VALUES = "asPaddingValues"
val PIXEL_READS = mapOf("getTop" to 1, "getBottom" to 1, "getLeft" to 2, "getRight" to 2)
const val TO_DP = "toDp"

/** The receivers that take a pixel read, which is an `Int`, and the ones that take every value. */
val PIXEL_TYPES = setOf("Int", "kotlin.Int", "Number", "kotlin.Number")
val ANY_TYPES = setOf("Any", "kotlin.Any")

/**
 * Functions that hold a `Dp` between others, each with its number of arguments: Compose's extensions on `Dp`, and
 * Kotlin's on any `Comparable`. (`coerceIn(range)` hides its bounds in one argument, so it is not here.)
 */
val DP_CLAMPS = mapOf("coerceAtLeast" to 1, "coerceAtMost" to 1, "coerceIn" to 2)
val CLAMP_PACKAGES = setOf("androidx.compose.ui.unit", "kotlin.ranges")
val DP_TYPES = setOf("Dp", "androidx.compose.ui.unit.Dp", "Comparable", "kotlin.Comparable")

/** Top-level functions that pick one `Dp` of two, each with its package; Kotlin's take more than two as well. */
const val KOTLIN_COMPARISONS = "kotlin.comparisons"
val DP_PICKS = mapOf(
    "max" to "androidx.compose.ui.unit", "min" to "androidx.compose.ui.unit",
    "maxOf" to KOTLIN_COMPARISONS, "minOf" to KOTLIN_COMPARISONS,
)

/** Compose's functions from one `WindowInsets` to another: some of its sides, or it and a second one. */
const val ONLY = "only"
val INSETS_OPERATORS = setOf("add", "union", "exclude")

/** The calls that build insets from amounts of the app's own. */
val AMOUNT_BUILDERS = WINDOW_INSETS_TYPES + PADDING_VALUES

/** Kotlin's scope functions whose lambda's parameter is the value they are called on. */
val SUBJECT_SCOPES = setOf("let", "also", "takeIf", "takeUnless")

/** Kotlin's scope functions that make their subject the receiver: `with(density) { … }`, `density.run { … }`. */
const val KOTLIN = "kotlin"
const val WITH = "with"
const val RUN = "run"
const val APPLY = "apply"
const val LET = "let"

/** A same-file `val LocalGap = compositionLocalOf { … }` makes `LocalGap.current` a runtime value. */
val COMPOSITION_LOCAL_FACTORIES = setOf("compositionLocalOf", "staticCompositionLocalOf")
const val COMPOSE_RUNTIME = "androidx.compose.runtime"

/** Runtime calls whose value is their lambda's result: `remember { RoundedCornerShape(DsRadius.md) }`. */
val REMEMBERING_CALLS = setOf("remember", "derivedStateOf")

/** The parameter of [REMEMBERING_CALLS] that holds the calculation, when it is passed by name. */
const val CALCULATION_PARAMETER = "calculation"

/** The package prefix of Compose's own declarations: an import from elsewhere makes a modifier name another one. */
const val COMPOSE_PREFIX = "androidx.compose."

/** `Brush` gradient factories and `SolidColor(…)`, whose colour arguments are judged like a value call's. */
val BRUSH_OWNER = "androidx.compose.ui.graphics" to "Brush"
val BRUSH_GRADIENTS = setOf("linearGradient", "verticalGradient", "horizontalGradient", "radialGradient", "sweepGradient")
val BRUSH_COLOR_PARAMETERS = setOf("colors", "colorStops")
val SOLID_COLOR = "androidx.compose.ui.graphics" to "SolidColor"

/** Collection builders whose elements are a gradient's colours: `listOf(DsColor.a, DsColor.b)`. */
val COLOR_LIST_CALLS = setOf("listOf", "arrayOf")

/** The infix call of a gradient stop, `0f to DsColor.a`, whose right side is the colour. */
const val PAIR_CALL = "to"

/** `animateDpAsState(…)`, `animateColorAsState(…)`: a `val … by` one is allowed when its target value is. */
val ANIMATE_AS_STATE = Regex("animate\\w*AsState")
const val TARGET_VALUE = "targetValue"

/** `.copy(…)` on an allowed value is allowed where no spacing goes; its constrained named arguments are judged on their own. */
const val COPY_CALL = "copy"

/** A lambda's implicit parameter, a runtime value like a declared one. */
const val IMPLICIT_LAMBDA_PARAMETER = "it"

// ---- DsHardcodedText ----

/** Where a call shows an argument to the user: its positions among the unnamed arguments, and its parameter names. */
data class TextSink(val positions: Set<Int>, val parameters: Set<String>)

/**
 * Calls that show text. `Text`, `BasicText`, `AnnotatedString` and `CustomAccessibilityAction` are Compose's unless
 * a qualifier or an import names another package; `makeText` counts on `Toast`; `append` counts inside
 * `buildAnnotatedString { }`; `showSnackbar` counts on any receiver.
 */
val TEXT_SINKS = mapOf(
    "Text" to TextSink(setOf(0), setOf("text")),
    "BasicText" to TextSink(setOf(0), setOf("text")),
    "AnnotatedString" to TextSink(setOf(0), setOf("text")),
    "CustomAccessibilityAction" to TextSink(setOf(0), setOf("label")),
    "append" to TextSink(setOf(0), setOf("text")),
    "showSnackbar" to TextSink(setOf(0, 1), setOf("message", "actionLabel")),
    "makeText" to TextSink(setOf(1), setOf("text")),
)

/** The package prefix of the Compose (and Glance) text calls, for a qualified or imported spelling. */
const val ANDROIDX_PREFIX = "androidx."

/** `Toast.makeText(…)`: the owner, bare or as `android.widget.Toast`. */
val TOAST_OWNER = "android.widget" to "Toast"
const val MAKE_TEXT = "makeText"

/** `append(…)` shows text only inside this builder's lambda. */
const val APPEND = "append"
const val ANNOTATED_STRING_BUILDER = "buildAnnotatedString"
const val ANNOTATED_STRING_PACKAGE = "androidx.compose.ui.text"

/** `AnnotatedString.Builder` scopes whose lambda keeps the builder as its receiver: `withStyle(…) { append(…) }`. */
val ANNOTATED_STRING_SCOPES = setOf("withStyle", "withLink", "withAnnotation")

/** `showSnackbar(…)`, on `SnackbarHostState`, explicit or implicit. */
const val SHOW_SNACKBAR = "showSnackbar"

/** Named arguments that show text on any call. A lambda value (`label = { Text(…) }`) is judged inside. */
val TEXT_PARAMETERS = setOf("contentDescription", "onClickLabel", "stateDescription", "label", "placeholder", "title")

/** Semantics properties that are read aloud, assigned inside a [SEMANTICS_CALLS] lambda. */
val SEMANTICS_TEXT_PROPERTIES = setOf("contentDescription", "stateDescription", "paneTitle")
val SEMANTICS_CALLS = setOf("semantics", "clearAndSetSemantics")
const val SEMANTICS_PACKAGE = "androidx.compose.ui.semantics"

/** A function annotated with a preview annotation (`@Preview`, `@PreviewLightDark`, `@ThemePreviews`) shows samples. */
const val PREVIEW_MARK = "Preview"

/** A Unicode letter: a literal without one (`"—"`, `"42"`, `""`) is no copy. */
val LETTER = Regex("\\p{L}")

/**
 * Compose animation and transition functions (androidx.compose.animation and animation.core) whose `label` names the
 * animation in the inspector and is never shown: `animateFloatAsState(x, label = "alpha")`.
 */
val ANIMATION_FUNCTIONS = setOf(
    "animateFloatAsState", "animateDpAsState", "animateColorAsState", "animateIntAsState", "animateIntOffsetAsState",
    "animateIntSizeAsState", "animateOffsetAsState", "animateRectAsState", "animateSizeAsState", "animateValueAsState",
    "updateTransition", "rememberTransition", "createChildTransition", "rememberInfiniteTransition",
    "animateFloat", "animateDp", "animateColor", "animateInt", "animateIntOffset", "animateIntSize", "animateOffset",
    "animateRect", "animateSize", "animateValue",
    "AnimatedContent", "AnimatedVisibility", "Crossfade", "Animatable",
)

/** The [ANIMATION_FUNCTIONS] besides `animate*AsState` that are top-level, never extensions, so never on a value. */
val TOP_LEVEL_ANIMATION_FUNCTIONS = setOf("updateTransition", "rememberTransition", "rememberInfiniteTransition")

/** The package every [ANIMATION_FUNCTIONS] lives under. */
const val ANIMATION_PACKAGE = "androidx.compose.animation"

/** The debug-label parameter of [ANIMATION_FUNCTIONS]. */
const val ANIMATION_LABEL = "label"
