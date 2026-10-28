package app.izzy.ui.theme

import androidx.compose.ui.graphics.Color

val Amber = Color(0xFFF5C542)
val Gap = 16.dp
val Label = 12.sp

val LightScheme = lightColorScheme(
    primary = Color(0xFF123456), // test input
    onPrimary = Amber,
    background = Color(0xFFFAFAFA), // test input
)

val DarkScheme = darkColorScheme(
    primary = Color(0xFF654321), // test input
)
// Test input: values other than izzy_bg and Amber are synthetic.
