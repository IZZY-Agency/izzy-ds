package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ParseHealthAnalyzerTest {
    @Test
    fun `reports one violation for a file the parser cannot read`() {
        val violations = ParseHealthAnalyzer.analyze(parse("fun a( {")) // test input

        assertEquals(listOf(RuleIds.UNPARSABLE), violations.map { it.ruleId })
        val violation = violations.single()
        assertEquals("a()", violation.symbol)
        assertEquals("", violation.snippet)
        assertTrue("Expecting ')'" in violation.message, violation.message)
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
