// Do not edit directly, this file was auto-generated.

package agency.izzy.ds.tokens

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Immutable
class DsColorValues(
    val actionPrimary: Color,
    val borderControl: Color,
    val borderDivider: Color,
    val focusRing: Color,
    val statusError: Color,
    val statusSuccess: Color,
    val surfacePage: Color,
    val surfaceRaised: Color,
    val textBody: Color,
    val textDefault: Color,
    val textLink: Color,
    val textMuted: Color,
    val textOnAction: Color,
)

@Immutable
class DsValues(
    val color: DsColorValues,
)

// izzy-ds: a Compose theme provides its values through CompositionLocals, as MaterialTheme does; this one is part of the generated DsTheme
@Suppress("ComposeCompositionLocalUsage")
internal val LocalDsValues = staticCompositionLocalOf<DsValues> { error("No DsValues provided: wrap the content in DsTheme { }") }

internal val DsValuesIzzyLight = DsValues(
    color = DsColorValues(
        actionPrimary = Color(0xff101219),
        borderControl = Color(0xff7d84a0),
        borderDivider = Color(0xffcfd3e3),
        focusRing = Color(0xff2e3148),
        statusError = Color(0xffa8261f),
        statusSuccess = Color(0xff1d6b3a),
        surfacePage = Color(0xffeceef5),
        surfaceRaised = Color(0xffffffff),
        textBody = Color(0xff2e3148),
        textDefault = Color(0xff101219),
        textLink = Color(0xff7d5800),
        textMuted = Color(0xff555c76),
        textOnAction = Color(0xfff5c542),
    ),
)

internal val DsValuesIzzyDark = DsValues(
    color = DsColorValues(
        actionPrimary = Color(0xfff5c542),
        borderControl = Color(0xff626a8a),
        borderDivider = Color(0xff2e3148),
        focusRing = Color(0xfff5c542),
        statusError = Color(0xfff87171),
        statusSuccess = Color(0xff4ade80),
        surfacePage = Color(0xff0a0b10),
        surfaceRaised = Color(0xff101219),
        textBody = Color(0xffbcc1cb),
        textDefault = Color(0xffdddacf),
        textLink = Color(0xfff5c542),
        textMuted = Color(0xff8b92a5),
        textOnAction = Color(0xff0a0b10),
    ),
)

object DsColor {
    val actionPrimary: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.actionPrimary
    val borderControl: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.borderControl
    val borderDivider: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.borderDivider
    val focusRing: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.focusRing
    val statusError: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.statusError
    val statusSuccess: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.statusSuccess
    val surfacePage: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.surfacePage
    val surfaceRaised: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.surfaceRaised
    val textBody: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.textBody
    val textDefault: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.textDefault
    val textLink: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.textLink
    val textMuted: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.textMuted
    val textOnAction: Color @Composable @ReadOnlyComposable get() = LocalDsValues.current.color.textOnAction
}

enum class DsBrand(val id: String) {
    Izzy("izzy"),
    ;

    companion object {
        fun fromId(id: String): DsBrand =
            requireNotNull(entries.firstOrNull { it.id == id }) { "Unknown DsBrand id: " + id }
    }
}

enum class DsAppearance(val id: String) {
    Light("light"),
    Dark("dark"),
    ;

    companion object {
        fun fromId(id: String): DsAppearance =
            requireNotNull(entries.firstOrNull { it.id == id }) { "Unknown DsAppearance id: " + id }
    }
}

class DsRenderOverride(val brand: DsBrand?, val appearance: DsAppearance?)

// izzy-ds: a Compose theme provides its values through CompositionLocals, as MaterialTheme does; this one is part of the generated DsTheme
@Suppress("ComposeCompositionLocalUsage")
val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }

@Composable
@ReadOnlyComposable
fun dsSystemAppearance(): DsAppearance = if (isSystemInDarkTheme()) DsAppearance.Dark else DsAppearance.Light
