package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtFile
import kotlin.test.Test
import kotlin.test.assertEquals

/** Files of many ordinary composables that repeat one binding name: each analysis stays near-linear (N19). */
class ScaleTest {
    private val settings = TokenSettings(setOf("DsSpace.inlineMd"), emptySet())
    private val count = 2_000

    /** Runs the three analyzers on [file] twice, prints each one's best time, and returns the token findings. */
    private fun measure(label: String, file: KtFile): List<String> {
        val best = LongArray(3) { Long.MAX_VALUE }
        var found = emptyList<String>()
        repeat(2) {
            val runs = listOf(
                { RawValueAnalyzer.analyze(file) },
                { HardcodedTextAnalyzer.analyze(file) },
                { TokenUseAnalyzer.analyze(file, settings).also { v -> found = v.map { it.element.text } } },
            )
            runs.forEachIndexed { index, run ->
                val started = System.nanoTime()
                run()
                best[index] = minOf(best[index], (System.nanoTime() - started) / 1_000_000)
            }
        }
        println("N19 timing: $label, $count composables: raw ${best[0]} ms, text ${best[1]} ms, token ${best[2]} ms")
        return found
    }

    @Test
    fun `N19 analyzes composables that each take modifier and use it twice`() {
        // test input
        val code = (1..count).joinToString("\n") {
            "@Composable fun Row$it(modifier: Modifier) { Box(modifier.padding(DsSpace.inlineMd)) { Spacer(modifier) } }"
        } + "\n@Composable fun Bad(modifier: Modifier) { Box(modifier.padding(brandGap())) }\n"

        assertEquals(listOf("brandGap()"), measure("modifier used twice", parse(code)))
    }

    @Test
    fun `N19 analyzes composables that each declare a parameter of one repeated name`() {
        // test input: the reviewer's shape, a parameter named Modifier that each call reads
        val code = (1..count).joinToString("\n") {
            "@Composable fun Row$it(Modifier: Modifier) { Box(Modifier.padding(DsSpace.inlineMd)) }"
        } + "\n@Composable fun Bad(Modifier: Modifier) { Box(Modifier.padding(brandGap())) }\n"

        assertEquals(emptyList(), measure("parameter named Modifier", parse(code)))
    }
}
