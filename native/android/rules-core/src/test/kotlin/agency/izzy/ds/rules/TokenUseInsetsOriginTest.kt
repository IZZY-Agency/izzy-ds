package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * What `DsTokenUse` reads of an inset before it accepts it: every part the file shows. The accepted forms are a closed
 * list, so a visible amount in any other place of the expression keeps the finding.
 */
class TokenUseInsetsOriginTest {
    // Bare names, as Task 8 writes them (test input).
    private val settings = TokenSettings(
        registrySymbols = setOf("DsSpace.stackXl", "DsRadius.control", "DsColor.surface"),
        aliasSymbols = emptySet(),
    )

    private fun flagged(code: String): List<String> {
        val file = parse(code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        return TokenUseAnalyzer.analyze(file, settings).map { it.element.text }
    }

    @Test
    fun `copy hides no argument in a spacing position`() {
        // test input: nothing that takes spacing has a copy of Compose's, so it is the project's own function
        val code = """
            fun Dp.copy(extra: Int): Dp = this + extra.dp
            fun a(bars: PaddingValues) = Modifier.padding(bars.calculateTopPadding().copy(24))
            fun b(bars: PaddingValues) { val top = bars.calculateTopPadding(); Modifier.padding(top.copy(24)) }
            fun c() = Modifier.background(DsColor.surface.copy(alpha = level))
        """

        assertEquals(listOf("bars.calculateTopPadding().copy(24)", "top.copy(24)"), flagged(code).filter { "copy" in it })
    }
}
