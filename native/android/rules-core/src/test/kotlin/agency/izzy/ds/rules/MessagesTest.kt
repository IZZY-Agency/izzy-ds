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
