// Do not edit directly, this file was auto-generated.

package agency.izzy.ds.tokens

import androidx.annotation.FontRes
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

data class DsFonts(val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)

// izzy-ds: a Compose theme provides its values through CompositionLocals, as MaterialTheme does; this one is part of the generated DsTheme
@Suppress("ComposeCompositionLocalUsage")
val LocalDsFonts = staticCompositionLocalOf<DsFonts> { error("No DsFonts: build DsFonts from your app's own font resources (dsVariableFontFamily or dsStaticFontFamily, with DsFontWeights) and pass it as DsTheme(fonts = …) or provide it through LocalDsFonts") }

// The weights each family is used at, for dsVariableFontFamily / dsStaticFontFamily.
object DsFontWeights {
    val jetBrainsMono: List<FontWeight> = listOf(FontWeight(600), FontWeight(700))
    val spaceGrotesk: List<FontWeight> = listOf(FontWeight(400), FontWeight(700))
}

// One variable font file, instanced at each weight.
@OptIn(ExperimentalTextApi::class)
fun dsVariableFontFamily(@FontRes resId: Int, weights: List<FontWeight>): FontFamily =
    FontFamily(weights.map { w -> Font(resId, weight = w, variationSettings = FontVariation.Settings(FontVariation.weight(w.weight))) })

// One static font file per weight: weights[i] is resIds[i].
fun dsStaticFontFamily(weights: List<FontWeight>, resIds: List<Int>): FontFamily {
    require(weights.size == resIds.size) { "dsStaticFontFamily: " + weights.size + " weights but " + resIds.size + " font resources" }
    return FontFamily(weights.zip(resIds) { w, id -> Font(id, weight = w) })
}

@Immutable
class DsTypographyValues(
    val body: TextStyle,
    val eyebrow: TextStyle,
    val label: TextStyle,
    val title: TextStyle,
)

// izzy-ds: a Compose theme provides its values through CompositionLocals, as MaterialTheme does; this one is part of the generated DsTheme
@Suppress("ComposeCompositionLocalUsage")
internal val LocalDsTypography = staticCompositionLocalOf<DsTypographyValues> { error("No DsTypographyValues provided: wrap the content in DsTheme { }") }

object DsTypography {
    val body: TextStyle @Composable @ReadOnlyComposable get() = LocalDsTypography.current.body
    val eyebrow: TextStyle @Composable @ReadOnlyComposable get() = LocalDsTypography.current.eyebrow
    val label: TextStyle @Composable @ReadOnlyComposable get() = LocalDsTypography.current.label
    val title: TextStyle @Composable @ReadOnlyComposable get() = LocalDsTypography.current.title
}

internal fun dsTypographyIzzyLight(fonts: DsFonts): DsTypographyValues = DsTypographyValues(
    body = TextStyle(fontFamily = fonts.spaceGrotesk, fontSize = 16.sp, fontWeight = FontWeight(400), lineHeight = 1.5.em, letterSpacing = 0.sp),
    eyebrow = TextStyle(fontFamily = fonts.jetBrainsMono, fontSize = 13.sp, fontWeight = FontWeight(600), lineHeight = 1.35.em, letterSpacing = 1.95.sp),
    label = TextStyle(fontFamily = fonts.jetBrainsMono, fontSize = 13.sp, fontWeight = FontWeight(700), lineHeight = 1.5.em, letterSpacing = 0.78.sp),
    title = TextStyle(fontFamily = fonts.spaceGrotesk, fontSize = 24.sp, fontWeight = FontWeight(700), lineHeight = 1.5.em, letterSpacing = 0.sp),
)

internal fun dsTypographyIzzyDark(fonts: DsFonts): DsTypographyValues = DsTypographyValues(
    body = TextStyle(fontFamily = fonts.spaceGrotesk, fontSize = 16.sp, fontWeight = FontWeight(400), lineHeight = 1.5.em, letterSpacing = 0.sp),
    eyebrow = TextStyle(fontFamily = fonts.jetBrainsMono, fontSize = 13.sp, fontWeight = FontWeight(600), lineHeight = 1.35.em, letterSpacing = 1.95.sp),
    label = TextStyle(fontFamily = fonts.jetBrainsMono, fontSize = 13.sp, fontWeight = FontWeight(700), lineHeight = 1.5.em, letterSpacing = 0.78.sp),
    title = TextStyle(fontFamily = fonts.spaceGrotesk, fontSize = 24.sp, fontWeight = FontWeight(700), lineHeight = 1.5.em, letterSpacing = 0.sp),
)

internal val DsColorSchemeIzzyLight = lightColorScheme(
    primary = DsValuesIzzyLight.color.actionPrimary,
    onPrimary = DsValuesIzzyLight.color.textOnAction,
    primaryContainer = DsValuesIzzyLight.color.surfaceRaised,
    onPrimaryContainer = DsValuesIzzyLight.color.textDefault,
    inversePrimary = DsValuesIzzyLight.color.actionPrimary,
    secondary = DsValuesIzzyLight.color.actionPrimary,
    onSecondary = DsValuesIzzyLight.color.textOnAction,
    secondaryContainer = DsValuesIzzyLight.color.surfaceRaised,
    onSecondaryContainer = DsValuesIzzyLight.color.textDefault,
    tertiary = DsValuesIzzyLight.color.actionPrimary,
    onTertiary = DsValuesIzzyLight.color.textOnAction,
    tertiaryContainer = DsValuesIzzyLight.color.surfaceRaised,
    onTertiaryContainer = DsValuesIzzyLight.color.textDefault,
    background = DsValuesIzzyLight.color.surfacePage,
    onBackground = DsValuesIzzyLight.color.textDefault,
    surface = DsValuesIzzyLight.color.surfacePage,
    onSurface = DsValuesIzzyLight.color.textDefault,
    surfaceVariant = DsValuesIzzyLight.color.surfaceRaised,
    onSurfaceVariant = DsValuesIzzyLight.color.textMuted,
    surfaceTint = DsValuesIzzyLight.color.actionPrimary,
    inverseSurface = DsValuesIzzyLight.color.textDefault,
    inverseOnSurface = DsValuesIzzyLight.color.surfacePage,
    error = DsValuesIzzyLight.color.statusError,
    onError = DsValuesIzzyLight.color.textOnAction,
    errorContainer = DsValuesIzzyLight.color.statusError,
    onErrorContainer = DsValuesIzzyLight.color.textOnAction,
    outline = DsValuesIzzyLight.color.borderControl,
    outlineVariant = DsValuesIzzyLight.color.borderDivider,
    scrim = DsValuesIzzyLight.color.surfacePage,
    surfaceBright = DsValuesIzzyLight.color.surfacePage,
    surfaceDim = DsValuesIzzyLight.color.surfacePage,
    surfaceContainer = DsValuesIzzyLight.color.surfaceRaised,
    surfaceContainerHigh = DsValuesIzzyLight.color.surfaceRaised,
    surfaceContainerHighest = DsValuesIzzyLight.color.surfaceRaised,
    surfaceContainerLow = DsValuesIzzyLight.color.surfacePage,
    surfaceContainerLowest = DsValuesIzzyLight.color.surfacePage,
    primaryFixed = DsValuesIzzyLight.color.actionPrimary,
    primaryFixedDim = DsValuesIzzyLight.color.actionPrimary,
    onPrimaryFixed = DsValuesIzzyLight.color.textOnAction,
    onPrimaryFixedVariant = DsValuesIzzyLight.color.textOnAction,
    secondaryFixed = DsValuesIzzyLight.color.actionPrimary,
    secondaryFixedDim = DsValuesIzzyLight.color.actionPrimary,
    onSecondaryFixed = DsValuesIzzyLight.color.textOnAction,
    onSecondaryFixedVariant = DsValuesIzzyLight.color.textOnAction,
    tertiaryFixed = DsValuesIzzyLight.color.actionPrimary,
    tertiaryFixedDim = DsValuesIzzyLight.color.actionPrimary,
    onTertiaryFixed = DsValuesIzzyLight.color.textOnAction,
    onTertiaryFixedVariant = DsValuesIzzyLight.color.textOnAction,
)

internal val DsColorSchemeIzzyDark = darkColorScheme(
    primary = DsValuesIzzyDark.color.actionPrimary,
    onPrimary = DsValuesIzzyDark.color.textOnAction,
    primaryContainer = DsValuesIzzyDark.color.surfaceRaised,
    onPrimaryContainer = DsValuesIzzyDark.color.textDefault,
    inversePrimary = DsValuesIzzyDark.color.actionPrimary,
    secondary = DsValuesIzzyDark.color.actionPrimary,
    onSecondary = DsValuesIzzyDark.color.textOnAction,
    secondaryContainer = DsValuesIzzyDark.color.surfaceRaised,
    onSecondaryContainer = DsValuesIzzyDark.color.textDefault,
    tertiary = DsValuesIzzyDark.color.actionPrimary,
    onTertiary = DsValuesIzzyDark.color.textOnAction,
    tertiaryContainer = DsValuesIzzyDark.color.surfaceRaised,
    onTertiaryContainer = DsValuesIzzyDark.color.textDefault,
    background = DsValuesIzzyDark.color.surfacePage,
    onBackground = DsValuesIzzyDark.color.textDefault,
    surface = DsValuesIzzyDark.color.surfacePage,
    onSurface = DsValuesIzzyDark.color.textDefault,
    surfaceVariant = DsValuesIzzyDark.color.surfaceRaised,
    onSurfaceVariant = DsValuesIzzyDark.color.textMuted,
    surfaceTint = DsValuesIzzyDark.color.actionPrimary,
    inverseSurface = DsValuesIzzyDark.color.textDefault,
    inverseOnSurface = DsValuesIzzyDark.color.surfacePage,
    error = DsValuesIzzyDark.color.statusError,
    onError = DsValuesIzzyDark.color.textOnAction,
    errorContainer = DsValuesIzzyDark.color.statusError,
    onErrorContainer = DsValuesIzzyDark.color.textOnAction,
    outline = DsValuesIzzyDark.color.borderControl,
    outlineVariant = DsValuesIzzyDark.color.borderDivider,
    scrim = DsValuesIzzyDark.color.surfacePage,
    surfaceBright = DsValuesIzzyDark.color.surfacePage,
    surfaceDim = DsValuesIzzyDark.color.surfacePage,
    surfaceContainer = DsValuesIzzyDark.color.surfaceRaised,
    surfaceContainerHigh = DsValuesIzzyDark.color.surfaceRaised,
    surfaceContainerHighest = DsValuesIzzyDark.color.surfaceRaised,
    surfaceContainerLow = DsValuesIzzyDark.color.surfacePage,
    surfaceContainerLowest = DsValuesIzzyDark.color.surfacePage,
    primaryFixed = DsValuesIzzyDark.color.actionPrimary,
    primaryFixedDim = DsValuesIzzyDark.color.actionPrimary,
    onPrimaryFixed = DsValuesIzzyDark.color.textOnAction,
    onPrimaryFixedVariant = DsValuesIzzyDark.color.textOnAction,
    secondaryFixed = DsValuesIzzyDark.color.actionPrimary,
    secondaryFixedDim = DsValuesIzzyDark.color.actionPrimary,
    onSecondaryFixed = DsValuesIzzyDark.color.textOnAction,
    onSecondaryFixedVariant = DsValuesIzzyDark.color.textOnAction,
    tertiaryFixed = DsValuesIzzyDark.color.actionPrimary,
    tertiaryFixedDim = DsValuesIzzyDark.color.actionPrimary,
    onTertiaryFixed = DsValuesIzzyDark.color.textOnAction,
    onTertiaryFixedVariant = DsValuesIzzyDark.color.textOnAction,
)

internal fun dsMaterialTypography(typography: DsTypographyValues): Typography = Typography(
    displayLarge = typography.title,
    displayMedium = typography.title,
    displaySmall = typography.title,
    headlineLarge = typography.title,
    headlineMedium = typography.title,
    headlineSmall = typography.title,
    titleLarge = typography.title,
    titleMedium = typography.title,
    titleSmall = typography.title,
    bodyLarge = typography.body,
    bodyMedium = typography.body,
    bodySmall = typography.body,
    labelLarge = typography.label,
    labelMedium = typography.label,
    labelSmall = typography.label,
)

internal fun dsShapes(values: DsValues): Shapes = Shapes(
    extraSmall = RoundedCornerShape(DsRadius.control),
    small = RoundedCornerShape(DsRadius.control),
    medium = RoundedCornerShape(DsRadius.surface),
    large = RoundedCornerShape(DsRadius.surface),
    extraLarge = RoundedCornerShape(DsRadius.surface),
)

internal fun dsValuesFor(brand: DsBrand, appearance: DsAppearance): DsValues = when (brand) {
    DsBrand.Izzy -> when (appearance) {
        DsAppearance.Light -> DsValuesIzzyLight
        DsAppearance.Dark -> DsValuesIzzyDark
    }
}

internal fun dsColorSchemeFor(brand: DsBrand, appearance: DsAppearance): androidx.compose.material3.ColorScheme = when (brand) {
    DsBrand.Izzy -> when (appearance) {
        DsAppearance.Light -> DsColorSchemeIzzyLight
        DsAppearance.Dark -> DsColorSchemeIzzyDark
    }
}

internal fun dsTypographyFor(brand: DsBrand, appearance: DsAppearance, fonts: DsFonts): DsTypographyValues = when (brand) {
    DsBrand.Izzy -> when (appearance) {
        DsAppearance.Light -> dsTypographyIzzyLight(fonts)
        DsAppearance.Dark -> dsTypographyIzzyDark(fonts)
    }
}

@Composable
fun DsTheme(
    brand: DsBrand = LocalDsRenderOverride.current?.brand ?: DsBrand.Izzy,
    appearance: DsAppearance = LocalDsRenderOverride.current?.appearance ?: dsSystemAppearance(),
    fonts: DsFonts = LocalDsFonts.current,
    content: @Composable () -> Unit,
) {
    val values_ = dsValuesFor(brand, appearance)
    val typography_ = remember(brand, appearance, fonts) { dsTypographyFor(brand, appearance, fonts) }
    CompositionLocalProvider(
        LocalDsValues provides values_,
        LocalDsFonts provides fonts,
        LocalDsTypography provides typography_,
    ) {
        MaterialTheme(colorScheme = dsColorSchemeFor(brand, appearance), typography = dsMaterialTypography(typography_), shapes = dsShapes(values_), content = content)
    }
}
