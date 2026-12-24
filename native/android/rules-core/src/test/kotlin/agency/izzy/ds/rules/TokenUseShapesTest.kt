package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

/** `DsTokenUse` and `DsRawValue` on every way Compose foundation builds a shape (issue 165, point 2). */
class TokenUseShapesTest {
    // Bare names, as Task 8 writes them (test input).
    private val settings = TokenSettings(registrySymbols = setOf("DsRadius.control"), aliasSymbols = emptySet())

    private fun parsed(code: String) = parse(code.trimIndent()).also { file ->
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
    }

    private fun flagged(code: String): List<String> =
        TokenUseAnalyzer.analyze(parsed(code), settings).map { it.element.text }

    private fun raw(code: String): List<String> = RawValueAnalyzer.analyze(parsed(code)).map { it.element.text }

    @Test
    fun `accepts a shape built only from tokens, whichever constructor builds it`() {
        // test input: every shape constructor of androidx.compose.foundation.shape, and the corner sizes they take
        val code = """
            import androidx.compose.foundation.shape.AbsoluteCutCornerShape as Cut

            @Composable fun A() {
                Card(shape = AbsoluteRoundedCornerShape(DsRadius.control)) {}
                Card(shape = AbsoluteRoundedCornerShape(topLeft = DsRadius.control, topRight = 0.dp)) {}
                Card(shape = Cut(DsRadius.control)) {}
                Card(shape = RoundedCornerShape(CornerSize(DsRadius.control))) {}
                Card(shape = CutCornerShape(CornerSize(DsRadius.control), ZeroCornerSize, ZeroCornerSize, ZeroCornerSize)) {}
                val shape = androidx.compose.foundation.shape.AbsoluteCutCornerShape(DsRadius.control)
                Box(Modifier.clip(shape))
            }
        """

        assertEquals(emptyList(), flagged(code))
        assertEquals(emptyList(), raw(code))
    }

    @Test
    fun `accepts a GenericShape, whose builder draws in pixels and is no design value`() {
        // test input: bare floats are normal in a builder, and no rule judges a pixel float (issue 165, point 1)
        val code = """
            @Composable fun A() {
                Card(shape = GenericShape { size, _ ->
                    moveTo(size.width / 2f, 0f)
                    lineTo(size.width - 12f, size.height)
                    close()
                }) {}
                Box(Modifier.clip(androidx.compose.foundation.shape.GenericShape { size, _ -> addOval(size.toRect()) }))
            }
        """

        assertEquals(emptyList(), flagged(code))
        assertEquals(emptyList(), raw(code))
    }

    @Test
    fun `reports a corner built from a literal, once, at the literal`() {
        // test input: a Dp, a percentage and a pixel amount
        val code = """
            @Composable fun A() {
                val percent = 40
                Card(shape = AbsoluteRoundedCornerShape(8.dp)) {}
                Card(shape = AbsoluteRoundedCornerShape(50)) {}
                Card(shape = AbsoluteCutCornerShape(topLeft = 6f)) {}
                Card(shape = RoundedCornerShape(CornerSize(30))) {}
                Card(shape = AbsoluteCutCornerShape(percent)) {}
            }
        """

        assertEquals(listOf("40", "8.dp", "50", "6f", "30"), raw(code))
        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `reports a corner built from an unknown value, at that value`() {
        // test input
        val code = """
            @Composable fun A() {
                Card(shape = AbsoluteRoundedCornerShape(brandRadius())) {}
                Card(shape = AbsoluteCutCornerShape(DsRadius.control, other.radius)) {}
                Card(shape = RoundedCornerShape(CornerSize(brandCorner()))) {}
            }
        """

        assertEquals(listOf("brandRadius()", "other.radius", "brandCorner()"), flagged(code))
    }

    @Test
    fun `a Dp literal inside a GenericShape is DsRawValue's finding alone`() {
        // test input
        val code = "@Composable fun A() { Card(shape = GenericShape { _, _ -> lineTo(with(density) { 8.dp.toPx() }, 0f) }) {} }"

        assertEquals(listOf("8.dp"), raw(code))
        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `another library's shape of the same name is a finding`() {
        // test input
        val code = """
            import com.example.shapes.AbsoluteRoundedCornerShape
            import com.example.shapes.GenericShape

            @Composable fun A() {
                Card(shape = AbsoluteRoundedCornerShape(DsRadius.control)) {}
                Card(shape = GenericShape { size, _ -> addOval(size.toRect()) }) {}
            }
        """

        assertEquals(
            listOf("AbsoluteRoundedCornerShape(DsRadius.control)", "GenericShape { size, _ -> addOval(size.toRect()) }"),
            flagged(code),
        )
    }

    @Test
    fun `a GenericShape is Compose's only in its builder form and with no declaration of that name in the file`() {
        // test input
        val declared = """
            fun GenericShape(percent: Int): Shape = shapeFor(percent)
            @Composable fun A() { Card(shape = GenericShape(50)) {} }
        """
        val shadowed = """
            fun GenericShape(draw: () -> Unit): Shape = brandShape()
            @Composable fun A() { Card(shape = GenericShape { }) {} }
        """
        val passed = "@Composable fun A() { Card(shape = GenericShape(50)) {}; Card(shape = GenericShape(::drawTicket)) {} }"

        assertEquals(listOf("GenericShape(50)"), flagged(declared))
        assertEquals(listOf("GenericShape { }"), flagged(shadowed))
        assertEquals(listOf("GenericShape(50)", "GenericShape(::drawTicket)"), flagged(passed))
    }
}
