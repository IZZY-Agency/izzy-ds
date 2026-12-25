package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.psiUtil.collectDescendantsOfType
import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import org.junit.jupiter.api.function.ThrowingSupplier
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals

class RawValueAnalyzerTest {
    /** What the rule flags in [code], which must parse: a file with a syntax error would pass every `[]` test. */
    private fun flagged(code: String): List<String> {
        val file = parse(code)
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        return RawValueAnalyzer.analyze(file).map { it.element.text }
    }

    @Test
    fun `flags raw literals`() {
        // test input
        val code = """
            val a = 13.dp
            val b = g.dp
            val c = 14.sp
            val d = 1.5.em
            val e = Dp(4f)
            val f = Color(0xFF0A0B10)
            val h = Color(red = 1f, green = 0f, blue = 0f)
            val i = Color.Red
            val j = FontWeight.Bold
            val k = FontWeight(600)
            val l = FontFamily.Monospace
            val m = TextStyle(fontSize = DsFont.sizeBody)
            val n = RoundedCornerShape(50)
            val o = tween(300)
            val p = CubicBezierEasing(0.2f, 0f, 0f, 1f)
            val q = base.copy(alpha = 0.5f)
        """.trimIndent()

        assertEquals(
            listOf(
                "13.dp", "g.dp", "14.sp", "1.5.em", "Dp(4f)", "Color(0xFF0A0B10)",
                "Color(red = 1f, green = 0f, blue = 0f)", "Color.Red", "FontWeight.Bold", "FontWeight(600)",
                "FontFamily.Monospace", "TextStyle(fontSize = DsFont.sizeBody)", "50", "300",
                "CubicBezierEasing(0.2f, 0f, 0f, 1f)", "alpha = 0.5f",
            ),
            flagged(code),
        )
    }

    @Test
    fun `flags the remaining constructs`() {
        // test input
        val code = """
            val a = TextUnit(14f, TextUnitType.Sp)
            val b = SpanStyle(color = DsColor.textDefault)
            val c = FontFamily(Font(R.font.brand))
            val d = CutCornerShape(6)
            val e = spring(stiffness = 200f)
            val f = snap(120)
            val g = keyframes { durationMillis = 450 }
            val h = c.copy(red = 0.5f, green = 0.5f, blue = 0.5f)
        """.trimIndent()

        assertEquals(
            listOf(
                "TextUnit(14f, TextUnitType.Sp)", "SpanStyle(color = DsColor.textDefault)",
                "FontFamily(Font(R.font.brand))", "6", "200f", "120", "450",
                "red = 0.5f", "green = 0.5f", "blue = 0.5f",
            ),
            flagged(code),
        )
    }

    @Test
    fun `allows neutral and token values`() {
        // test input
        val code = """
            val a = 0.dp
            val b = Dp.Unspecified
            val c = Dp.Hairline
            val d = Color.Transparent
            val e = TextUnit.Unspecified
            val f = CircleShape
            val g = RoundedCornerShape(DsRadius.control)
            val h = tween(DsMotion.durationShort)
            val i = DsTypography.bodyMd.copy(color = DsColor.textMuted)
            val j = Modifier.weight(1f)
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `allows every neutral zero receiver and Color Unspecified`() {
        // test input
        val code = """
            val a = 0f.sp
            val b = 0.0.em
            val c = Color.Unspecified
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `allows a zero in every numeric form`() {
        // test input
        val code = """
            val a = 0.0f.dp
            val b = 0F.sp
            val c = 0.00.dp
            val d = 0.0F.em
            val e = 0x0.dp
            val f = 0e5.dp
            val g = RoundedCornerShape(0)
            val h = tween(delayMillis = 0)
            val i = keyframes { delayMillis = 0 }
            val j = base.copy(alpha = 0f)
            val k = DsColor.textDefault.copy(-0.0f)
            val l = DsColor.textDefault.copy(-0.5f)
            val m = (-0f).dp
        """.trimIndent()

        assertEquals(listOf("-0.5f"), flagged(code))
    }

    @Test
    fun `flags non-zero literals that start with a zero`() {
        // test input
        val code = """
            val a = 0.01.dp
            val b = 0x10.sp
            val c = RoundedCornerShape(0.5f)
        """.trimIndent()

        assertEquals(listOf("0.01.dp", "0x10.sp", "0.5f"), flagged(code))
    }

    @Test
    fun `reads an Owner Companion receiver as the owner and never flags Companion itself`() {
        // test input
        val code = """
            val a = Color.Companion.Red
            val b = Color.Companion
            val c = Color.Companion.Transparent
            val d = FontWeight.Companion.Bold
            val e = FontFamily.Companion
        """.trimIndent()

        assertEquals(listOf("Color.Companion.Red", "FontWeight.Companion.Bold"), flagged(code))
    }

    @Test
    fun `flags raw colour factories and fully qualified raw values`() {
        // test input
        val code = """
            val a = Color.hsv(210f, 0.5f, 0.5f)
            val b = Color.hsl(210f, 0.5f, 0.5f)
            val c = Color.Companion.hsv(1f, 1f, 1f)
            val d = androidx.compose.ui.graphics.Color.Red
            val e = androidx.compose.ui.graphics.Color(0xFF0A0B10)
            val f = androidx.compose.ui.graphics.Color.Companion.hsl(1f, 1f, 1f)
            val g = androidx.compose.ui.text.font.FontWeight.Bold
            val h = androidx.compose.ui.graphics.Color.Transparent
            val i = other.Color.Red
        """.trimIndent()

        assertEquals(
            listOf(
                "Color.hsv(210f, 0.5f, 0.5f)", "Color.hsl(210f, 0.5f, 0.5f)", "Color.Companion.hsv(1f, 1f, 1f)",
                "androidx.compose.ui.graphics.Color.Red", "Color(0xFF0A0B10)",
                "androidx.compose.ui.graphics.Color.Companion.hsl(1f, 1f, 1f)",
                "androidx.compose.ui.text.font.FontWeight.Bold",
            ),
            flagged(code),
        )
    }

    @Test
    fun `flags positional copy channels on a colour source`() {
        // test input
        val code = """
            val a = DsColor.textDefault.copy(0.5f)
            val b = Color.Red.copy(0.5f, 1f)
            val c = Color(0xFF0A0B10).copy(0.5f)
            val d = androidx.compose.ui.graphics.Color.Companion.Red.copy(0.5f)
            val e = Color.hsv(1f, 1f, 1f).copy(0.5f)
            val f = MaterialTheme.colorScheme.primary.copy(0.5f)
            val g = LocalContentColor.current.copy(0.5f)
            val h = DsBrandColor.accent.copy(0.5f)
            val tint = DsColor.textMuted
            val alias = tint
            val i = alias.copy(0.5f)
            val j = DsColor.textDefault.copy(DsAlpha.disabled)
        """.trimIndent()

        assertEquals(
            listOf(
                "0.5f", "Color.Red", "0.5f", "1f", "Color(0xFF0A0B10)", "0.5f",
                "androidx.compose.ui.graphics.Color.Companion.Red", "0.5f", "Color.hsv(1f, 1f, 1f)", "0.5f",
                "0.5f", "0.5f", "0.5f", "0.5f",
            ),
            flagged(code),
        )
    }

    @Test
    fun `allows positional copy arguments on any other receiver`() {
        // test input
        val code = """
            val a = Offset.copy(4f)
            val b = offset.copy(4f, 8f)
            val c = Offset.Zero.copy(4f)
            val d = other.Color.Red.copy(0.5f)
            val e = DsSpace.inlineMd.copy(0.5f)
            val f = MaterialTheme.typography.bodyMedium.copy(0.5f)
            fun g(position: Offset) = position.copy(4f)
            val mixed = DsColor.textMuted
            fun h(mixed: Offset) = mixed.copy(4f)
            val p = q
            val q = p
            val r = p.copy(0.5f)
            fun s(level: State<Float>) = level.value.copy(0.5f)
            val t by animateFloatAsState(1f)
            val u = t.copy(0.5f)
            fun v(anything: Any) = anything.copy(0.5f)
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `flags positional copy channels on typed colour declarations`() {
        // test input
        val code = """
            fun a(tint: Color) = tint.copy(0.5f)
            fun b(tintOrNull: androidx.compose.ui.graphics.Color?) = tintOrNull?.copy(0.5f)
            fun c(state: State<Color>) = state.value.copy(0.5f)
            val brand: Color = brandColor()
            val d = brand.copy(0.5f)
            val animated by animateColorAsState(DsColor.textMuted)
            val e = animated.copy(0.5f)
            val read = animateColorAsState(DsColor.textMuted).value
            val f = read.copy(0.5f)
            val g = animateColorAsState(DsColor.textMuted).value.copy(0.5f)
            val holder = animateColorAsState(DsColor.textMuted)
            val h = holder.value.copy(0.5f)
        """.trimIndent()

        assertEquals(List(8) { "0.5f" }, flagged(code))
    }

    @Test
    fun `flags positional copy channels on an unlabelled this property`() {
        // test input
        val code = """
            class Badge(val accent: Color, val offset: Offset) {
                fun faded() = this.accent.copy(0.5f)
                fun moved() = this.offset.copy(4f)
                fun labelled() = this@Badge.accent.copy(0.5f)
            }
        """.trimIndent()

        assertEquals(listOf("0.5f"), flagged(code))
    }

    @Test
    fun `allows the edge-to-edge activity's android graphics Color TRANSPARENT`() {
        // test input
        val code = """
            package agency.example

            import android.graphics.Color
            import android.os.Bundle
            import androidx.activity.ComponentActivity
            import androidx.activity.SystemBarStyle
            import androidx.activity.compose.setContent
            import androidx.activity.enableEdgeToEdge

            class MainActivity : ComponentActivity() {
                override fun onCreate(savedInstanceState: Bundle?) {
                    enableEdgeToEdge(
                        statusBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
                        navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
                    )
                    super.onCreate(savedInstanceState)
                    setContent { App() }
                }
            }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `flags every other android graphics Color constant`() {
        // test input
        val imported = """
            import android.graphics.Color

            val a = Color.BLACK
            val b = Color.TRANSPARENT
        """.trimIndent()
        // test input
        val qualified = """
            val a = android.graphics.Color.BLACK
            val b = android.graphics.Color.TRANSPARENT
        """.trimIndent()
        // test input: without the import, a bare Color is Compose's, which has no TRANSPARENT
        val composeOnly = """
            import android.graphics.Color as AndroidColor

            val a = Color.TRANSPARENT
        """.trimIndent()

        assertEquals(listOf("Color.BLACK"), flagged(imported))
        assertEquals(listOf("android.graphics.Color.BLACK"), flagged(qualified))
        assertEquals(listOf("Color.TRANSPARENT"), flagged(composeOnly))
    }

    @Test
    fun `allows constructors that build a zero value`() {
        // test input
        val code = """
            val a = Dp(0f)
            val b = Dp(0)
            val c = Dp(value = 0.0f)
            val d = TextUnit(0f, TextUnitType.Sp)
            val e = TextUnit(type = TextUnitType.Em, value = 0f)
            val f = Color(0)
            val g = Color(0x00000000)
            val h = Color(0f, 0f, 0f, 0f)
            val i = Color(red = 0f, green = 0f, blue = 0f, alpha = 0f)
            val j = androidx.compose.ui.graphics.Color(0L)
            val k = CubicBezierEasing(0f, 0f, 0f, 0f)
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `flags constructors that build a non-zero value`() {
        // test input
        val code = """
            val a = Dp(13f)
            val b = Dp(gap)
            val c = Color(0f, 0f, 0f)
            val d = Color(red = 0, green = 0, blue = 0)
            val e = Color(0f, 0f, 0f, level)
            val f = TextStyle()
        """.trimIndent()

        assertEquals(
            listOf("Dp(13f)", "Dp(gap)", "Color(0f, 0f, 0f)", "Color(red = 0, green = 0, blue = 0)",
                "Color(0f, 0f, 0f, level)", "TextStyle()"),
            flagged(code),
        )
    }

    @Test
    fun `flags named copy channels on any receiver`() {
        // test input
        val code = """
            val a = base.copy(alpha = 0.5f)
            val b = offset.copy(red = 0.5f, x = 4f)
            val c = base.copy(alpha = DsAlpha.disabled)
            val d = base.copy(level)
        """.trimIndent()

        assertEquals(listOf("alpha = 0.5f", "red = 0.5f"), flagged(code))
    }

    @Test
    fun `ignores the package directive and imports`() {
        // test input
        val code = """
            package agency.example.dp

            import androidx.compose.ui.unit.dp
            import androidx.compose.ui.unit.sp as fontUnit
            import androidx.compose.ui.unit.em

            val a = DsSpace.inlineMd
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `flags keyframes timings only inside a keyframes lambda`() {
        // test input
        val code = """
            val a = keyframes {
                durationMillis = 450
                delayMillis = 20
                0.5f at 100
            }
            val b = other { durationMillis = 450 }
            fun c() { durationMillis = 450 }
        """.trimIndent()

        assertEquals(listOf("450", "20"), flagged(code))
    }

    @Test
    fun `reports each violation with its rule, enclosing symbol and snippet`() {
        // test input
        val code = """
            @file:Annotated(1.dp)
            val top = 13.dp
            class Outer {
                fun inner() {
                    Box(Modifier.padding(14.dp))
                }
            }
        """.trimIndent()

        assertEquals(
            listOf(
                Triple(RuleIds.RAW_VALUE, null, "1.dp"),
                Triple(RuleIds.RAW_VALUE, "top", "13.dp"),
                Triple(RuleIds.RAW_VALUE, "Outer.inner()", "14.dp"),
            ),
            RawValueAnalyzer.analyze(parse(code)).map { Triple(it.ruleId, it.symbol, it.snippet) },
        )
    }

    @Test
    fun `names enclosing declarations, not lambdas or the primary constructor`() {
        // test input
        val code = """
            fun S() { Column { Text(fontSize = 3.sp) } }
            fun T() { a { b { c { Text(fontSize = 4.sp) } } } }
            class A(val d: Dp = 1.dp)
            class B { constructor(e: Dp = 2.dp) }
            val x = object : Foo { val y = 5.dp }
        """.trimIndent()

        assertEquals(
            listOf("S()", "T()", "A.d", "B.<init>(Dp).e", "x.<object:Foo>.y"),
            RawValueAnalyzer.analyze(parse(code)).map { it.symbol },
        )
    }

    @Test
    fun `leaves a receiver with an incomplete declared type unresolved`() {
        // test input: broken code, as an editor holds it while typing
        val file = parse("fun f(state: () ->) = state.value.copy(0.5f)")
        val declarations = file.collectDescendantsOfType<KtNamedDeclaration>().groupBy { it.name.orEmpty() }
        val copy = file.collectDescendantsOfType<KtDotQualifiedExpression> { "copy" in it.selectorExpression?.text.orEmpty() }

        assertEquals(false, ColorSources(declarations).isColor(copy.last().receiverExpression))
    }

    @Test
    fun `reads a declared state type through comments and whitespace`() {
        // test input
        val code = """
            fun a(s: State</* theme */ Color>) = s.value.copy(0.5f)
            fun b(t: androidx . compose . runtime . MutableState< Color /* tint */ ?>) = t.value.copy(0.6f)
            fun c(u: /* c */ Color /* d */ ?) = u?.copy(0.7f)
        """.trimIndent()

        assertEquals(listOf("0.5f", "0.6f", "0.7f"), flagged(code))
    }

    @Test
    fun `returns nothing for a selector chain of 2000 links`() {
        // test input: valid code with no design value in it
        val code = "val x = root" + ".child".repeat(2000)

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `resolves long alias chains declared in two functions once`() {
        // test input: every name is declared twice, so resolving it again at each level would be exponential
        val colors = (1..200).joinToString("\n") { "    val a$it = a${it - 1}" }
        val states = (1..200).joinToString("\n") { "    val s$it = s${it - 1}" }
        val body = "    val a0 = DsColor.textDefault\n$colors\n    val s0 = animateColorAsState(a0)\n$states\n" +
            "    a200.copy(0.5f)\n    s200.value.copy(0.6f)\n"
        val code = "fun f() {\n$body}\nfun g() {\n$body}\n"
        val file = parse(code)

        val found = assertTimeoutPreemptively(Duration.ofSeconds(30), ThrowingSupplier { RawValueAnalyzer.analyze(file) })

        assertEquals(listOf("0.5f", "0.6f", "0.5f", "0.6f"), found.map { it.element.text })
    }

    @Test
    fun `leaves a cycle of aliases unresolved`() {
        // test input: names that only name each other are no colour, whichever is asked first
        val code = """
            data class Tint(val value: Float)
            class Cycle {
                val a: Tint = this.b
                val b: Tint = this.a
                val s: State<Tint> = this.t
                val t: State<Tint> = this.s
                fun f() = listOf(a.copy(0.5f), b.copy(0.6f), s.value.copy(0.7f))
            }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `judges an amount through its parentheses`() {
        // test input
        val code = """
            val a = Modifier.width((-0f).dp)
            val b = Color((0))
            val c = Dp(-((0f)))
            val d = DsColor.textDefault.copy(alpha = (0.5f))
            val e = RoundedCornerShape((15))
            val f = DsColor.textDefault.copy(((0.4f)))
            val g = tween((((300))))
        """.trimIndent()

        assertEquals(listOf("alpha = (0.5f)", "(15)", "((0.4f))", "(((300)))"), flagged(code))
    }

    @Test
    fun `reads a fully qualified animateColorAsState as a colour state`() {
        // test input
        val code = """
            fun a() = androidx.compose.animation.animateColorAsState(DsColor.textDefault).value.copy(0.5f)
            fun b() {
                val tint by androidx.compose.animation.animateColorAsState(DsColor.textDefault)
                tint.copy(0.6f)
            }
            fun c() {
                val state = androidx.compose.animation.animateColorAsState(DsColor.textDefault)
                state.value.copy(0.7f)
            }
            fun d() = other.animation.animateColorAsState(Offset.Zero).value.copy(0.8f)
        """.trimIndent()

        assertEquals(listOf("0.5f", "0.6f", "0.7f"), flagged(code))
    }

    @Test
    fun `flags keyframes timings set on this or through a parenthesised lambda`() {
        // test input
        val code = """
            val a = keyframes<Float> { this.durationMillis = 300 }
            val b = keyframes<Float>(({ delayMillis = 100 }))
            val c = keyframes<Float>(init = (({ this.durationMillis = 200 })))
            val h = keyframes<Float> { this@keyframes.delayMillis = 250 }
            val d = keyframes<Float> { this.delayMillis = 0 }
            val e = keyframes<Float> { config.durationMillis = 400 }
            val f = keyframes<Float> { with(other) { this.durationMillis = 500 } }
            class Outer { var durationMillis = 0; val g = keyframes<Float> { this@Outer.durationMillis = 600 } }
        """.trimIndent()

        assertEquals(listOf("300", "100", "200", "250"), flagged(code))
    }

    @Test
    fun `checks a qualified constructor against the Compose packages`() {
        // test input
        val code = """
            val a = java.awt.Color(image.getRGB(0, 0), true)
            val b = androidx.compose.ui.graphics.Color(0xFF0A0B10)
            val c = androidx.compose.ui.unit.Dp(4f)
            val d = androidx.compose.ui.unit.TextUnit(4f, TextUnitType.Sp)
            val e = androidx.compose.ui.text.font.FontWeight(600)
            val f = androidx.compose.ui.text.font.FontFamily(Font(R.font.brand))
            val g = androidx.compose.ui.text.TextStyle()
            val h = androidx.compose.ui.text.SpanStyle()
            val i = androidx.compose.animation.core.CubicBezierEasing(0.2f, 0f, 0f, 1f)
            val j = com.example.pdf.TextStyle(bold = true)
        """.trimIndent()

        assertEquals(
            listOf("b", "c", "d", "e", "f", "g", "h", "i"),
            RawValueAnalyzer.analyze(parse(code)).map { it.symbol },
        )
    }

    @Test
    fun `takes a bare Color imported from elsewhere as no Compose colour`() {
        // test input
        val foreign = """
            import java.awt.Color

            val a = Color(255, 0, 0)
        """.trimIndent()
        val compose = """
            import androidx.compose.ui.graphics.Color

            val b = Color(0xFF0A0B10)
        """.trimIndent()

        assertEquals(emptyList(), flagged(foreign))
        assertEquals(listOf("Color(0xFF0A0B10)"), flagged(compose))
    }

    @Test
    fun `leaves a file this parser cannot read to the engine that runs it again`() {
        // test input: one broken function between two that the parser recovers
        val code = """
            fun ok() = 12.dp
            fun broken() { val x = }
            fun later() = 13.sp
        """.trimIndent()
        val file = parse(code)

        assertEquals(listOf(RuleIds.UNPARSABLE), ParseHealthAnalyzer.analyze(file).map { it.ruleId })
        assertEquals(emptyList(), RawValueAnalyzer.analyze(file))
    }

    @Test
    fun `judges the amounts inside a draw style as anywhere else (issue 163)`() {
        // test input: a width in pixels (issue 165) and one in dp, each at its literal
        val code = """
            import androidx.compose.ui.graphics.drawscope.Stroke

            fun DrawScope.a() {
                drawRect(color = DsColor.textDefault, style = Stroke(width = 2f))
                drawRect(color = DsColor.textDefault, style = Stroke(width = 2.dp.toPx()))
            }
        """.trimIndent()

        assertEquals(listOf("2f", "2.dp"), flagged(code))
    }
}
