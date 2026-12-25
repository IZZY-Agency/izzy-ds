package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

class MessagesTest {
    @Test
    fun `appends the percent-encoded symbol and snippet`() {
        assertEquals(
            "Use a token [izzy-ds:symbol=ServicesScreen;snippet=Modifier.padding%2813.dp%29]",
            izzyMessage("Use a token", "ServicesScreen", "Modifier.padding(13.dp)"), // test input
        )
    }

    @Test
    fun `percent-encodes every UTF-8 byte outside the unreserved set`() {
        assertEquals(
            "Use a token [izzy-ds:symbol=%C3%A9%20%C3%BC;snippet=A-z_0.9~%3B%3D%5D]",
            izzyMessage("Use a token", "é ü", "A-z_0.9~;=]"), // test input
        )
    }

    @Test
    fun `leaves the symbol out at file level`() {
        assertEquals(
            "Use a token [izzy-ds:snippet=13.dp]",
            izzyMessage("Use a token", null, "13.dp"), // test input
        )
    }

    @Test
    fun `a value the rule cannot follow is not called wrong, and the message says what a team can do (issue 102)`() {
        // test input: a shape of another file, a token the registry does not have, a stroke's and an inset's value
        val code = """
            import androidx.compose.foundation.layout.WindowInsets
            import androidx.compose.ui.graphics.drawscope.Stroke

            fun a() = Surface(shape = ticketShape()) {}
            fun b() = Modifier.padding(DsSpace.unknownGap)
            fun DrawScope.c() { val r = (center - Offset(2f, 2f)).getDistance(); Stroke(r / 12) }
            fun d() = WindowInsets(top = brandGap())
        """.trimIndent()
        val follow = "the rule reads this file alone and does not see what it is"
        val exception = "if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress(\"DsTokenUse\")"

        assertEquals(
            listOf(
                "Cannot tell that 'ticketShape()' is a registry token for 'shape': $follow. Write the token here; $exception",
                "Use a registry token for 'padding' (found 'DsSpace.unknownGap')",
                "Cannot tell that 'r' is a registry token for 'Stroke': $follow. " +
                    "Write a token through toPx(), or Stroke.HairlineWidth; $exception",
                "Cannot tell that 'brandGap()' is a registry token for 'top': $follow. " +
                    "Write <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload; $exception",
            ),
            TokenUseAnalyzer.analyze(parse(code), TokenSettings(setOf("DsSpace.inlineMd"), emptySet())).map { it.message },
        )
    }

    @Test
    fun `a token that the registry does not have is told what a token looks like at its position`() {
        // test input: a layout distance, a stroke's width and an inset's side
        val code = """
            import androidx.compose.foundation.layout.WindowInsets
            import androidx.compose.ui.graphics.drawscope.Stroke

            fun a() = Modifier.padding(DsSpace.unknownGap)
            fun b() = Stroke(width = DsSpace.unknownGap.value)
            fun c() = WindowInsets(top = DsSpace.unknownGap)
        """.trimIndent()

        assertEquals(
            listOf(
                "Use a registry token for 'padding' (found 'DsSpace.unknownGap')",
                "Use a registry token through toPx(), or Stroke.HairlineWidth, for 'width' (found 'DsSpace.unknownGap.value')",
                "Use a registry token for 'top' (found 'DsSpace.unknownGap'): " +
                    "<token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload",
            ),
            TokenUseAnalyzer.analyze(parse(code), TokenSettings(setOf("DsSpace.inlineMd"), emptySet())).map { it.message },
        )
    }

    // The adapter's decodeIzzySuffix reads these exact strings: every character of a signature that could end the
    // suffix or a field (`]`, `;`, `=`) or upset percent-decoding is encoded.
    @Test
    fun `encodes a signature symbol`() {
        assertEquals(
            "Use a token [izzy-ds:symbol=Map%3CString%2CList%3CDp%3F%3E%3E.pad%28Int%2C%2A%29;snippet=12.dp]",
            izzyMessage("Use a token", "Map<String,List<Dp?>>.pad(Int,*)", "12.dp"), // test input
        )
    }

    @Test
    fun `encodes the symbols the analyzer builds for an extension and a secondary constructor`() {
        // test input
        val code = """
            fun Map<String, List<Dp?>>.pad(gap: Int, rows: List<*>) = 12.dp
            class B { constructor(e: Dp = 2.dp, n: Int) }
        """.trimIndent()

        assertEquals(
            listOf(
                "T [izzy-ds:symbol=%28Map%3CString%2CList%3CDp%3F%3E%3E%29.pad%28Int%2CList%3C%2A%3E%29;snippet=12.dp]",
                "T [izzy-ds:symbol=B.%3Cinit%3E%28Dp%2CInt%29.e;snippet=2.dp]",
            ),
            RawValueAnalyzer.analyze(parse(code)).map { izzyMessage("T", it.symbol, it.snippet) },
        )
    }
}
