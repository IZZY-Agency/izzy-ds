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
    fun `a density scope or a remember that can return early is opaque`() {
        // test input
        val code = """
            fun a(density: Density, insets: WindowInsets) = Modifier.padding(with(density) { if (fixed) return@with 24.toDp(); insets.getTop(this).toDp() })
            fun b(density: Density, insets: WindowInsets) = Modifier.padding(density.run { if (fixed) return@run 24.toDp(); insets.getTop(this).toDp() })
            fun c(density: Density, insets: WindowInsets) = Modifier.padding(with(density) here@{ insets?.getTop(this)?.toDp() ?: return@here 24.toDp() })
            fun d(bars: PaddingValues) = Modifier.padding(remember { if (fixed) return@remember brandGap(); bars.calculateTopPadding() })
            fun e(bars: PaddingValues) { val top = remember { if (fixed) return@remember brandGap(); bars.calculateTopPadding() }; Modifier.padding(top) }
        """

        assertEquals(
            listOf(
                "with(density) { if (fixed) return@with 24.toDp(); insets.getTop(this).toDp() }",
                "density.run { if (fixed) return@run 24.toDp(); insets.getTop(this).toDp() }",
                "with(density) here@{ insets?.getTop(this)?.toDp() ?: return@here 24.toDp() }",
                "remember { if (fixed) return@remember brandGap(); bars.calculateTopPadding() }",
                "top",
            ),
            flagged(code),
        )
    }

    @Test
    fun `a project's own with or run is no density scope`() {
        // test input
        val member = """
            class Sheet { fun run(block: Density.() -> Dp): Dp = brandGap() }
            fun a(sheet: Sheet, insets: WindowInsets) = Modifier.padding(sheet.run { insets.getTop(this).toDp() })
        """
        val imported = """
            import com.example.scope.with

            fun a(density: Density, insets: WindowInsets) = Modifier.padding(with(density) { insets.getTop(this).toDp() })
        """
        val more = "fun a(d: Density, insets: WindowInsets) = Modifier.padding(with(d, brandGap()) { insets.getTop(this).toDp() })"

        assertEquals(listOf("sheet.run { insets.getTop(this).toDp() }"), flagged(member))
        assertEquals(listOf("with(density) { insets.getTop(this).toDp() }"), flagged(imported))
        assertEquals(listOf("with(d, brandGap()) { insets.getTop(this).toDp() }"), flagged(more))
    }

    @Test
    fun `accepts statements before a density scope's one result`() {
        // test input: without an early return the last expression is the only value
        val code = """
            fun a(density: Density, insets: WindowInsets) = Modifier.padding(with(density) { val top = insets.getTop(this); top.toDp() })
        """

        assertEquals(emptyList(), flagged(code))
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
