package agency.izzy.ds.rules

import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import org.junit.jupiter.api.function.ThrowingSupplier
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals

/** `DsTokenUse` reads names as Kotlin resolves them: through imports, qualifiers and same-file bindings. */
class TokenUseResolutionTest {
    // Bare names, as Task 8 writes them (test input).
    private val settings = TokenSettings(
        registrySymbols = setOf("DsColor.textDefault", "DsSpace.inlineMd", "DsRadius.control"),
        aliasSymbols = setOf("MaterialTheme.colorScheme.primary"),
    )

    private fun flagged(vararg files: String): List<String> = files.flatMap { code ->
        val file = parse(code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        TokenUseAnalyzer.analyze(file, settings).map { it.element.text }
    }

    @Test
    fun `R01 reads a property through a safe call as through a dot, at any depth`() {
        // test input
        val deep = "s" + ".child".repeat(20)
        val found = flagged(
            """
            import androidx.compose.ui.Modifier

            fun row(state: RowState?) = Modifier.padding(state?.gap ?: DsSpace.inlineMd)
            fun deep(s: Node) = Modifier.padding($deep)
            fun deepSafe(s: Node?) = Modifier.padding(s?.child?.child?.gap ?: DsSpace.inlineMd)
            fun foreign() = Modifier.padding(other?.gap ?: DsSpace.inlineMd)
            """,
        )

        assertEquals(listOf("other?.gap"), found)
    }

    @Test
    fun `R02 reads system insets through an import alias and the full name`() {
        // test input: Compose's insets in three spellings, then another library's
        val found = flagged(
            """
            import androidx.compose.foundation.layout.WindowInsets as Insets
            import androidx.compose.foundation.layout.asPaddingValues
            import androidx.compose.foundation.layout.systemBars

            @Composable fun a() = Modifier.padding(Insets.systemBars.asPaddingValues())
            @Composable fun b() = Modifier.padding(androidx.compose.foundation.layout.WindowInsets.systemBars.asPaddingValues())
            """,
            """
            import com.example.layout.WindowInsets

            @Composable fun c() = Modifier.padding(WindowInsets.systemBars.asPaddingValues())
            """,
        )

        assertEquals(listOf("WindowInsets.systemBars.asPaddingValues()"), found)
    }

    @Test
    fun `R03 reads current on a same-file CompositionLocal as a runtime value`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.runtime.compositionLocalOf
            import androidx.compose.runtime.staticCompositionLocalOf

            val LocalGap = compositionLocalOf { Dp.Hairline }
            val LocalInset = staticCompositionLocalOf<Dp> { error("no inset") }
            val LocalEdge = androidx.compose.runtime.compositionLocalOf { Dp.Hairline }
            val LocalOther = makeLocal()

            @Composable fun a() = Modifier.padding(LocalGap.current).padding(LocalInset.current).padding(LocalEdge.current)
            @Composable fun b() = Modifier.padding(LocalOther.current)
            """,
        )

        assertEquals(listOf("LocalOther.current"), found)
    }

    @Test
    fun `R04 reads this on an extension receiver and a qualified companion property by its declaration`() {
        // test input
        val found = flagged(
            """
            fun RowState.row() = Modifier.padding(this.gap)

            class Card {
                companion object {
                    val gap @Composable get() = DsSpace.inlineMd
                    val bad get() = brandGap()
                }
                @Composable fun row() = Modifier.padding(Card.gap)
                fun worse() = Modifier.padding(Card.bad)
            }
            """,
        )

        assertEquals(listOf("Card.bad"), found)
    }

    @Test
    fun `R05 resolves a Defaults owner under an import alias`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.material3.ButtonDefaults as BD

            @Composable
            fun A(onClick: () -> Unit) {
                Button(onClick = onClick, contentPadding = BD.ContentPadding) {}
                Button(onClick = onClick, colors = BD.buttonColors(disabledContentColor = colorResource(R.color.muted))) {}
            }
            """,
        )

        assertEquals(listOf("colorResource(R.color.muted)"), found)
    }

    @Test
    fun `R06 reads an animation target through an alias and the full name`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.animation.core.animateDpAsState as animateGap

            @Composable
            fun A() {
                val gap by animateGap(DsSpace.inlineMd)
                Box(Modifier.padding(gap).offset(androidx.compose.animation.core.animateDpAsState(DsSpace.inlineMd).value))
                val bad by animateGap(brandGap())
                Box(Modifier.padding(bad))
            }
            """,
        )

        assertEquals(listOf("bad"), found)
    }

    @Test
    fun `R12 judges a gradient and SolidColor wherever they are built, once`() {
        // test input
        val found = flagged(
            """
            @Composable
            fun A() {
                val brush = Brush.linearGradient(listOf(brandColor(), DsColor.textDefault))
                Canvas(Modifier) { drawRect(brush = brush) }
                val solid = SolidColor(brandEdge())
                Box(Modifier.background(Brush.verticalGradient(listOf(brandTop(), DsColor.textDefault))))
            }
            """,
        )

        assertEquals(listOf("brandColor()", "brandEdge()", "brandTop()"), found)
    }

    @Test
    fun `R15 proves a wide alias graph with each dependency edge once`() {
        // test input: a0 is a token, each a(i) names a(i-1), and total adds them all
        val n = 4000
        val chain = (1..n).joinToString("\n") { "    val a$it = a${it - 1}" }
        val total = (1..n).joinToString(" + ") { "a$it" }
        val code = "@Composable fun f() {\n    val a0 = DsSpace.inlineMd\n$chain\n    val total = $total\n" +
            "    Box(Modifier.padding(total))\n    Box(Modifier.padding(brandGap()))\n}\n"

        val found = assertTimeoutPreemptively(Duration.ofSeconds(30), ThrowingSupplier { flagged(code) })

        // N23: the bad site beside the chain proves the analysis reached the sites, not only that it finished.
        assertEquals(listOf("brandGap()"), found)
    }

    @Test
    fun `R16 classifies a qualified value call by its qualifier, not by an import of its name`() {
        // test input
        val found = flagged(
            """
            import com.example.Box as RoundedCornerShape

            fun a() = androidx.compose.foundation.shape.RoundedCornerShape(brandRadius())
            fun b() = RoundedCornerShape(brandBox())
            """,
        )

        assertEquals(listOf("brandRadius()"), found)
    }

    @Test
    fun `R17 resolves imported Compose modifiers and spacedBy under a local name`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.foundation.layout.padding as pad
            import androidx.compose.foundation.layout.Arrangement.spacedBy as spacing
            import androidx.compose.foundation.layout.Arrangement.Absolute.spacedBy as absoluteSpacing

            fun a() = Modifier.pad(brandGap())

            @Composable
            fun B() {
                Row(horizontalArrangement = spacing(brandSpace())) {}
                Column(verticalArrangement = absoluteSpacing(brandAbsolute())) {}
            }
            """,
            """
            import com.example.layout.padding

            fun c() = Modifier.padding(foreignGap())
            """,
        )

        assertEquals(listOf("brandGap()", "brandSpace()", "brandAbsolute()"), found)
    }

    @Test
    fun `R18 lets a same-file binding named Modifier win over Compose's`() {
        // test input
        val found = flagged(
            """
            fun debug(Modifier: ForeignLayout) = Modifier.padding(loadGap())
            fun real() = Modifier.padding(brandGap())
            """,
        )

        assertEquals(listOf("brandGap()"), found)
    }

    @Test
    fun `reads remember and derivedStateOf through to their result, but not mutableStateOf`() {
        // test input: Compose's remember (bare, keyed, delegated, .value, aliased, fully qualified), then another one
        val found = flagged(
            """
            import androidx.compose.runtime.derivedStateOf
            import androidx.compose.runtime.getValue
            import androidx.compose.runtime.mutableStateOf
            import androidx.compose.runtime.remember

            @Composable
            fun A(compact: Boolean, wide: Boolean) {
                val shape = remember { RoundedCornerShape(DsRadius.control) }
                val pad = remember(compact) { if (compact) DsSpace.inlineMd else -DsSpace.inlineMd }
                val gap by remember { derivedStateOf { if (wide) DsSpace.inlineMd else -DsSpace.inlineMd } }
                val inset = remember { val base = DsSpace.inlineMd; base }
                val edge = androidx.compose.runtime.remember { DsSpace.inlineMd }
                val held = remember { derivedStateOf { DsSpace.inlineMd } }.value
                val brand = remember { brandGap() }
                val boxed by remember { mutableStateOf(DsSpace.inlineMd) }
                Box(Modifier.clip(shape).padding(pad).padding(gap).padding(inset).padding(edge).padding(held))
                Box(Modifier.padding(brand).padding(boxed))
            }
            """,
            """
            import androidx.compose.runtime.remember as keep

            @Composable
            fun B() {
                val gap = keep { DsSpace.inlineMd }
                Box(Modifier.padding(gap))
            }
            """,
            """
            import com.example.cache.remember

            @Composable
            fun C() {
                val gap = remember { DsSpace.inlineMd }
                Box(Modifier.padding(gap))
            }
            """,
        )

        assertEquals(listOf("brand", "boxed", "gap"), found)
    }

    @Test
    fun `N12 reads destructured lambda and loop parameters as runtime values, a destructured local by its value`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.foundation.lazy.LazyColumn
            import androidx.compose.foundation.lazy.items

            @Composable
            fun Rows(rows: List<Pair<Dp, String>>) {
                rows.forEach { (gap, title) -> Text(title, Modifier.padding(gap)) }
            }

            @Composable
            fun Items(list: List<Pair<Dp, Dp>>) {
                LazyColumn { items(list) { (start, end) -> Box(Modifier.padding(start).padding(end)) } }
            }

            @Composable
            fun Loop(rows: List<Pair<Dp, String>>) {
                for ((inset, _) in rows) Box(Modifier.padding(inset))
            }

            @Composable
            fun Local(pair: Pair<Dp, Dp>) {
                val (top, bottom) = pair
                Box(Modifier.padding(top).padding(bottom))
            }

            @Composable
            fun Loaded() {
                val (loadedTop, _) = loadPair()
                Box(Modifier.padding(loadedTop))
            }
            """,
        )

        assertEquals(listOf("loadedTop"), found)
    }

    @Test
    fun `N10 judges a qualified property by its owner's declaration, through nested objects and companions`() {
        // test input: two objects with a property of one name, a nested object, a companion
        val found = flagged(
            """
            object Card { val gap get() = DsSpace.inlineMd }
            object Debug { val gap get() = loadGap() }
            object Outer { object Inner { val gap = DsSpace.inlineMd } }
            class Theme { companion object { val edge = DsSpace.inlineMd } }
            object Bad { val edge = loadEdge() }

            fun a() = Modifier.padding(Card.gap)
            fun b() = Modifier.padding(Outer.Inner.gap)
            fun c() = Modifier.padding(Debug.gap)
            fun d() = Modifier.padding(Theme.edge)
            fun e() = Modifier.padding(Bad.edge)
            """,
        )

        assertEquals(listOf("Debug.gap", "Bad.edge"), found)
    }

    @Test
    fun `N17 reads the calculation of remember and derivedStateOf by name, trailing or positional, else flags the call`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.runtime.derivedStateOf
            import androidx.compose.runtime.remember
            import androidx.compose.runtime.structuralEqualityPolicy

            @Composable
            fun A(key: Int, calc: () -> Dp) {
                Box(Modifier.padding(derivedStateOf(calculation = { DsSpace.inlineMd }, policy = structuralEqualityPolicy()).value))
                Box(Modifier.padding(remember(calculation = { loadGap() }, key1 = key)))
                Box(Modifier.padding(remember(key, { DsSpace.inlineMd })).padding(remember(key) { DsSpace.inlineMd }))
                Box(Modifier.padding(remember(key, calc)))
            }
            """,
        )

        assertEquals(listOf("loadGap()", "remember(key, calc)"), found)
    }

    @Test
    fun `N11 reads a fully qualified SolidColor as Compose's, at a site and at construction`() {
        // test input
        val found = flagged(
            """
            fun a() = Modifier.background(androidx.compose.ui.graphics.SolidColor(DsColor.textDefault))
            fun b(): Brush {
                val brush = androidx.compose.ui.graphics.SolidColor(loadColor())
                return brush
            }
            """,
        )

        assertEquals(listOf("loadColor()"), found)
    }

    @Test
    fun `D01 takes a draw call's style = Stroke(…) for a draw style, not a text style (issue 163)`() {
        // test input: the Compose example's focus ring, whose width the caller passes
        val found = flagged(
            """
            import androidx.compose.foundation.Canvas
            import androidx.compose.ui.graphics.drawscope.Stroke

            @Composable
            fun FocusRing(stroke: Float, modifier: Modifier) {
                Canvas(modifier) {
                    drawRect(color = DsColor.textDefault, style = Stroke(stroke))
                }
            }
            """,
        )

        assertEquals(emptyList(), found)
    }

    @Test
    fun `D02 reads Stroke and Fill of drawscope through an import, an alias, the full name and a star import`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.ui.graphics.drawscope.Fill
            import androidx.compose.ui.graphics.drawscope.Stroke as Outline
            import androidx.compose.ui.graphics.drawscope.Fill as Solid

            fun DrawScope.a(w: Float) {
                drawCircle(color = DsColor.textDefault, style = Fill)
                drawRect(color = DsColor.textDefault, style = (Outline(width = w)))
                drawOval(color = DsColor.textDefault, style = Solid)
                drawLine(color = DsColor.textDefault, style = androidx.compose.ui.graphics.drawscope.Stroke(w))
                drawPath(path, color = DsColor.textDefault, style = androidx.compose.ui.graphics.drawscope.Fill)
            }
            """,
            """
            import androidx.compose.ui.graphics.drawscope.*

            fun DrawScope.b(w: Float) {
                drawRoundRect(color = DsColor.textDefault, style = Stroke(width = w))
                drawArc(color = DsColor.textDefault, startAngle = 0f, sweepAngle = 90f, useCenter = false, style = Fill)
            }
            """,
        )

        assertEquals(emptyList(), found)
    }

    @Test
    fun `D03 judges a Stroke or Fill that is not drawscope's, and a style it cannot resolve, as before`() {
        // test input: the app's own Stroke and Fill, by import, star import, same-file class and local binding
        val found = flagged(
            """
            import com.example.draw.Stroke

            fun DrawScope.a(w: Float) = drawRect(color = DsColor.textDefault, style = Stroke(w))
            """,
            """
            import com.example.draw.*

            fun DrawScope.b(w: Float) = drawRect(color = DsColor.textDefault, style = Stroke(w))
            fun DrawScope.c() = drawRect(color = DsColor.textDefault, style = Fill)
            """,
            """
            import androidx.compose.ui.graphics.drawscope.*

            class Stroke(val w: Float)

            fun DrawScope.d(w: Float) = drawRect(color = DsColor.textDefault, style = Stroke(w))
            fun DrawScope.e(shapes: Shapes, w: Float) = drawRect(color = DsColor.textDefault, style = shapes.Stroke(w))
            fun DrawScope.f() {
                val Fill = loadStyle()
                drawRect(color = DsColor.textDefault, style = Fill)
            }
            """,
            """
            import androidx.compose.ui.graphics.drawscope.Stroke

            fun DrawScope.g(w: Float) {
                drawRect(color = DsColor.textDefault, style = loadStyle())
                drawRect(color = DsColor.textDefault, style = if (w > 1f) Stroke(w) else Fill)
            }
            """,
        )

        assertEquals(
            listOf("Stroke(w)", "Stroke(w)", "Fill", "Stroke(w)", "shapes.Stroke(w)", "Fill", "loadStyle()", "Stroke(w)", "Fill"),
            found,
        )
    }

    @Test
    fun `D05 follows a same-file val to its draw style one step, as it follows a val to its token`() {
        // test input: a stroke named once and drawn twice; then names it cannot prove
        val found = flagged(
            """
            import androidx.compose.ui.graphics.drawscope.Fill
            import androidx.compose.ui.graphics.drawscope.Stroke as Outline

            private val hairline = androidx.compose.ui.graphics.drawscope.Stroke(1f)

            fun DrawScope.a(w: Float) {
                val stroke = Outline(width = w)
                val fill = (Fill)
                drawRect(color = DsColor.textDefault, style = stroke)
                drawCircle(color = DsColor.textDefault, style = stroke)
                drawOval(color = DsColor.textDefault, style = fill)
                drawLine(color = DsColor.textDefault, style = hairline)
            }

            fun DrawScope.b(w: Float) {
                var moving = Outline(w)
                val made = makeStroke(w)
                val again = stroke
                drawRect(color = DsColor.textDefault, style = moving)
                drawRect(color = DsColor.textDefault, style = made)
                drawRect(color = DsColor.textDefault, style = again)
            }

            fun DrawScope.c(w: Float) {
                val twice = Outline(w)
                drawRect(color = DsColor.textDefault, style = twice)
            }

            fun DrawScope.d() {
                val twice = loadStyle()
                drawRect(color = DsColor.textDefault, style = twice)
            }
            """,
        )

        assertEquals(listOf("moving", "made", "again", "twice", "twice"), found)
    }

    @Test
    fun `D04 still judges a text style at style`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.material3.Text
            import androidx.compose.ui.graphics.drawscope.Stroke
            import androidx.compose.ui.text.TextStyle

            @Composable
            fun A(label: String) {
                Text(label, style = DsTypography.bodyMd)
                Text(label, style = loadStyle())
                Text(label, style = TextStyle(color = loadColor()))
                BasicText(label, style = MaterialTheme.typography.bodyLarge)
            }
            """,
        )

        assertEquals(listOf("DsTypography.bodyMd", "loadStyle()", "loadColor()", "MaterialTheme.typography.bodyLarge"), found)
    }
}
