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
}
