package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

class ParseHealthAnalyzerTest {
    @Test
    fun `reports one violation for a file the parser cannot read`() {
        val violations = ParseHealthAnalyzer.analyze(parse("fun a( {")) // test input

        assertEquals(listOf(RuleIds.UNPARSABLE), violations.map { it.ruleId })
    }

    @Test
    fun `passes valid code`() {
        // test input
        val code = """
            fun a(gap: Int) {
                println(gap)
            }
        """.trimIndent()

        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(parse(code)))
    }
}
