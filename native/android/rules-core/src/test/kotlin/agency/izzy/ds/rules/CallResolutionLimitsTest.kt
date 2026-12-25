package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * What the rules say where a name is a call, a member or a receiver's, which the text of a file does not always settle
 * (issue #102). Some of these verdicts are not Kotlin's: they are held here so that a change of one is seen.
 */
class CallResolutionLimitsTest {
    private class Input(val name: String, val imports: String, val code: String, vararg val found: String)

    private val settings = TokenSettings(setOf("DsSpace.inlineMd", "DsSpace.stackXl"), emptySet())

    private fun fileOf(input: Input): String {
        val names = input.imports.split(' ').filter { it.isNotEmpty() }
        val header = if (names.any { it.startsWith("Debug") }) "package sample\n" else ""
        return header + names.joinToString("\n") { "import ${imports.getValue(it)}" } + "\n" + input.code.trimIndent()
    }

    private fun verdict(input: Input): List<String> = parse(fileOf(input)).let { file ->
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message })
        (RawValueAnalyzer.analyze(file) + TokenUseAnalyzer.analyze(file, settings) + HardcodedTextAnalyzer.analyze(file))
            .sortedBy { it.element.textRange.startOffset }.map { "${it.ruleId} ${it.element.text}" }
    }

    @Test
    fun `calls, members and receivers are resolved by name`() {
        val inputs = firstReview + secondReview
        assertEquals(
            inputs.joinToString("\n") { "${it.name}: ${it.found.toList()}" },
            inputs.joinToString("\n") { "${it.name}: ${verdict(it)}" },
        )
    }

    private val imports = mapOf(
        "padding" to "androidx.compose.foundation.layout.padding",
        "Column" to "androidx.compose.foundation.layout.Column",
        "Composable" to "androidx.compose.runtime.Composable",
        "remember" to "androidx.compose.runtime.remember",
        "Modifier" to "androidx.compose.ui.Modifier",
        "Dp" to "androidx.compose.ui.unit.Dp",
        "DpSize" to "androidx.compose.ui.unit.DpSize",
        "Text" to "androidx.compose.material3.Text",
        "M3Text" to "androidx.compose.material3.Text as M3Text",
        "material3.*" to "androidx.compose.material3.*",
        "Stroke" to "androidx.compose.ui.graphics.drawscope.Stroke",
        "graphics.*" to "androidx.compose.ui.graphics.*",
        "paneTitle" to "androidx.compose.ui.semantics.paneTitle",
        "semantics" to "androidx.compose.ui.semantics.semantics",
        "tween" to "androidx.compose.animation.core.tween",
        "animateFloatAsState" to "androidx.compose.animation.core.animateFloatAsState",
        "FloatAsInt" to "kotlin.Float as Int",
        "DebugText" to "sample.Text as DebugText",
        "DebugColor" to "sample.Color as DebugColor",
    )

    private val firstReview = listOf(
        Input("1.1 a local remember of a vararg", "padding Composable remember Modifier Dp", """
            @Composable fun demo(gap: Dp): Modifier {
                fun remember(vararg keys: Int) = keys.size
                return Modifier.padding(remember(1) { gap })
            }"""),
        Input("1.1 a local remember of an Int", "padding Composable remember Modifier Dp", """
            @Composable fun demo(gap: Dp): Modifier {
                fun remember(key: Int) = key
                return Modifier.padding(remember { gap })
            }"""),
        Input("1.2 the file's Text beside an import", "Text", """
            fun Text(tag: String, count: Int) = tag.repeat(count)
            fun demo() = Text("debug", 2)""", "DsHardcodedText \"debug\""),
        Input("1.2 the file's Stroke beside an import", "Stroke", """
            class Stroke(val width: Int)
            fun demo() = Stroke(width = 2)""", "DsRawValue 2"),
        Input("1.3 a member of a with receiver", "Text Composable", """
            class Writer { fun Text(text: String) = Unit }
            class Panel {
                val Text = "tag"
                @Composable fun draw(writer: Writer) = with(writer) { Text("debug") }
            }"""),
        Input("1.4 a Float for an Int parameter", "Stroke", """
            fun demo() {
                fun Stroke(width: Int) = width
                Stroke(width = 2f)
            }""", "DsRawValue 2f"),
        Input("1.5 a constructor's default before the parameter", "padding Modifier Dp", """
            fun configuredGap(): Dp = Dp.Unspecified
            private val gap = configuredGap()
            class Panel(val modifier: Modifier = Modifier.padding(gap), val gap: Dp = Dp.Unspecified)""", "DsTokenUse gap"),
        Input("1.5 a function's default before the parameter", "padding Modifier Dp", """
            fun configuredGap(): Dp = Dp.Unspecified
            private val gap = configuredGap()
            fun panel(modifier: Modifier = Modifier.padding(gap), gap: Dp = Dp.Unspecified) = modifier""", "DsTokenUse gap"),
        Input("1.6 this in a with block", "padding Modifier Dp", """
            fun configuredGap(): Dp = Dp.Unspecified
            class Style { val gap = configuredGap() }
            class Panel(val gap: Dp) {
                fun build(style: Style) = with(style) { Modifier.padding(this.gap) }
            }""", "DsTokenUse this.gap"),
        Input("1.6 a bare member in a with block", "padding Modifier Dp", """
            fun configuredGap(): Dp = Dp.Unspecified
            class Style { val gap = configuredGap() }
            class Panel(val gap: Dp) {
                fun build(style: Style) = with(style) { Modifier.padding(gap) }
            }""", "DsTokenUse gap"),
        Input("1.7 a plain constructor parameter and a member", "padding Modifier Dp", """
            open class Base
            fun configuredGap(): Dp = Dp.Unspecified
            class Panel(gap: Dp) : Base() {
                val gap get() = configuredGap()
                fun build() = Modifier.padding(gap)
            }""", "DsTokenUse gap"),
        Input("1.8 a member also with a plain lambda", "Modifier paneTitle semantics", """
            class Panel {
                fun also(block: () -> Unit) = block()
                fun draw() = Modifier.semantics { also { paneTitle = "Hello" } }
            }""", "DsHardcodedText \"Hello\""),
        Input("1.9 a member several classes have", "padding Modifier Dp", """
            class State(val gap: Dp)
            class C0(val gap: Dp)
            class C1(val gap: Dp)
            fun build(s: State) = with(s) { Modifier.padding(gap); Modifier.padding(gap) }"""),
        Input("1.10 a renamed Text of the file", "DebugText material3.* Composable", """
            fun Text(tag: String) = Unit
            @Composable fun demo() = Text("Hello")""", "DsHardcodedText \"Hello\""),
        Input("1.10 a renamed Color of the file", "DebugColor graphics.*", """
            object Color { val Red = 1 }
            fun demo() = Color.Red""", "DsRawValue Color.Red"),
        Input("1.11 an alias of Compose's Stroke", "", """
            typealias Stroke = androidx.compose.ui.graphics.drawscope.Stroke
            fun demo() = Stroke(width = 2f)"""),
        Input("1.11 an alias of Compose's Color", "", """
            typealias Color = androidx.compose.ui.graphics.Color
            fun demo() = Color.Red""", "DsRawValue Color.Red"),
        Input("1.12 an unrelated invoke", "Text Composable", """
            operator fun Int.invoke(block: () -> Unit) = block()
            @Composable fun demo(Text: String) { Text("Hello") }"""),
        Input("1.12 a function parameter and a named argument", "Text Composable", """
            @Composable fun demo(Text: () -> Unit) { Text(text = "Hello") }"""),
        Input("1.13 a member named it", "padding Modifier Dp", """
            fun configuredGap(): Dp = Dp.Unspecified
            class Panel {
                val it = configuredGap()
                fun build(gaps: List<Dp>) = gaps.map { Modifier.padding(it) }
            }""", "DsTokenUse it"),
        Input("1.14 a member called on this", "tween", """
            class Motion {
                fun tween(durationMillis: Int) = durationMillis
                fun demo() = this.tween(120)
            }""", "DsRawValue 120"),
        Input("1.15 the file's own remember", "padding Modifier Dp", """
            fun configuredGap(): Dp = Dp.Unspecified
            fun <T> remember(block: () -> T) = block()
            fun demo() = Modifier.padding(remember { configuredGap() })""", "DsTokenUse configuredGap()"),
        Input("1.16 an unknown token at a pixel site", "Stroke", """
            fun demo() = Stroke(width = DsSpace.unknownGap.value)""", "DsTokenUse DsSpace.unknownGap.value"),
        Input("1.17 a wrapper called Text", "M3Text Composable", """
            @Composable fun Text(title: String) = M3Text(title)
            @Composable fun demo() { Text(title = "Hello"); Text("Hello") }""", "DsHardcodedText \"Hello\"", "DsHardcodedText \"Hello\""),
    )

    private val secondReview = listOf(
        Input("2.1 an extension property on this", "padding Modifier Dp DpSize", """
            private val DpSize.edge: Dp get() = Dp.Unspecified
            fun spacer(screen: DpSize) = with(screen) { Modifier.padding(this.edge) }"""),
        Input("2.2 a member behind a plain constructor parameter", "padding Modifier Dp", """
            private fun normalize(gap: Dp): Dp = gap
            class Panel(gap: Dp) {
                val gap = normalize(gap)
                init { Modifier.padding(this.gap) }
            }""", "DsTokenUse this.gap"),
        Input("2.3 a spread", "padding Composable remember Modifier Dp", """
            @Composable fun demo(keys: Array<Any>, gap: Dp): Modifier {
                fun remember(key: Any, calculation: () -> Dp) = calculation()
                return Modifier.padding(remember(*keys) { gap })
            }"""),
        Input("2.4 a named vararg", "Stroke", """
            fun demo() {
                fun Stroke(vararg width: Float) = Unit
                Stroke(width = 2f)
            }""", "DsRawValue 2f"),
        Input("2.5 a member remember", "Column padding Composable remember Modifier Dp", """
            class Panel {
                fun remember(block: () -> Dp) = block()
                @Composable fun Draw(gap: Dp) {
                    Column { Modifier.padding(remember { gap }) }
                }
            }"""),
        Input("2.6 a private member of another class", "Column Text Composable", """
            class Debug { private fun Text(tag: String) = Unit }
            @Composable fun Screen() { Column { Text("Hello") } }""", "DsHardcodedText \"Hello\""),
        Input("2.7 an animation's label", "animateFloatAsState Column Composable", """
            class Debug { fun animateFloatAsState(targetValue: Float, label: String) = Unit }
            @Composable fun Screen() {
                Column { val alpha = animateFloatAsState(1f, label = "Fade") }
            }"""),
        Input("2.8 a member several classes have", "Column Text Composable", """
            class C0 { fun Text(tag: String) = Unit }
            class C1 { fun Text(tag: String) = Unit }
            @Composable fun Screen() { Column { Text("Hello"); Text("Hello") } }""", "DsHardcodedText \"Hello\"", "DsHardcodedText \"Hello\""),
        Input("2.9 a chain of aliases", "", """
            typealias S0 = androidx.compose.ui.graphics.drawscope.Stroke
            typealias S1 = S0
            typealias S2 = S1
            fun demo() { S2(width = 2f) }"""),
        Input("2.10 type arguments", "tween", """
            fun demo() {
                fun tween(durationMillis: Int) = Unit
                val spec = tween<Float>(120)
            }""", "DsRawValue 120"),
        Input("2.11 null for a type parameter", "Text", """
            fun demo() {
                fun <T> Text(message: String, data: T) = Unit
                Text("debug", null)
            }""", "DsHardcodedText \"debug\""),
        Input("2.12 an imported type under a built-in's name", "Stroke FloatAsInt", """
            fun demo() {
                fun Stroke(width: Int) = width
                Stroke(width = 2f)
            }""", "DsRawValue 2f"),
        Input("2.13 an alias of a function type", "material3.* Composable", """
            typealias Text = (String) -> Unit
            @Composable fun Screen() { Text("Hello") }""", "DsHardcodedText \"Hello\""),
        Input("2.14 the file's with and a plain lambda", "Modifier paneTitle semantics", """
            fun demo() {
                fun with(block: () -> Unit) = block()
                Modifier.semantics { with { paneTitle = "Hello" } }
            }"""),
    )
}
