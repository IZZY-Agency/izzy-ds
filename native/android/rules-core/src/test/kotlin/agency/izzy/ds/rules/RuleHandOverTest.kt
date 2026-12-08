package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

/** `DsRawValue` and `DsTokenUse` share every value between them: each is reported by exactly one of the two. */
class RuleHandOverTest {
    private val settings = TokenSettings(setOf("DsSpace.inlineMd", "DsRadius.control"), emptySet())

    /** Both rules' findings on [code], in document order, as (rule, text). */
    private fun combined(code: String): List<Pair<String, String>> {
        val file = parse(code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        return (RawValueAnalyzer.analyze(file) + TokenUseAnalyzer.analyze(file, settings))
            .sortedBy { it.element.textRange.startOffset }
            .map { it.ruleId to it.element.text }
    }

    @Test
    fun `R13 follows an immutable alias to a raw number at a numeric site and reports it once`() {
        // test input
        val found = combined(
            """
            @Composable fun a() { val percent = 50; Box(Modifier.clip(RoundedCornerShape(percent))) }
            @Composable fun b() { val none = 0; Box(Modifier.clip(RoundedCornerShape(none))) }
            @Composable fun c() { val base = 8; val radius = base; Box(Modifier.clip(RoundedCornerShape(radius)).clip(CutCornerShape(radius))) }
            @Composable fun d() { var mutable = 12; Box(Modifier.clip(RoundedCornerShape(mutable))) }
            @Composable fun e() { val token = DsRadius.control; Box(Modifier.clip(RoundedCornerShape(token))) }
            """,
        )

        assertEquals(
            listOf(RuleIds.RAW_VALUE to "50", RuleIds.RAW_VALUE to "8", RuleIds.TOKEN_USE to "mutable"),
            found,
        )
    }

    @Test
    fun `R14 leaves a unit read through a safe call to the raw rule alone`() {
        // test input
        val found = combined(
            """
            fun row(n: Int?) = Modifier.padding(n?.dp ?: DsSpace.inlineMd)
            fun col(n: Int) = Modifier.padding(n.dp)
            """,
        )

        assertEquals(listOf(RuleIds.RAW_VALUE to "n?.dp", RuleIds.RAW_VALUE to "n.dp"), found)
    }

    @Test
    fun `leaves a raw value inside remember to the raw rule, once`() {
        // test input
        val found = combined(
            """
            @Composable fun a() { val shape = remember { RoundedCornerShape(12.dp) }; Box(Modifier.clip(shape)) }
            """,
        )

        assertEquals(listOf(RuleIds.RAW_VALUE to "12.dp"), found)
    }

    @Test
    fun `N20 follows a long numeric alias chain once, to its literal`() {
        // test input: p0 is a raw number, each p(i) names p(i-1), and the shape names the last
        val n = 20_000
        val chain = (1..n).joinToString("\n") { "    val p$it = p${it - 1}" }
        val code = "@Composable fun f() {\n    val p0 = 50\n$chain\n    Box(Modifier.clip(RoundedCornerShape(p$n)))\n}\n"

        val started = System.nanoTime()
        val found = combined(code)
        println("N20 timing: $n aliases, ${(System.nanoTime() - started) / 1_000_000} ms")

        assertEquals(listOf(RuleIds.RAW_VALUE to "50"), found)
    }

    @Test
    fun `N14 leaves a raw alias at a numeric site to the raw rule whatever else the file names so`() {
        // test input: the alias, and an unrelated var of the same name in another function
        val found = combined(
            """
            fun shape(): Shape { val percent = 50; return RoundedCornerShape(percent) }
            fun other(): Int { var percent = 30; percent += 1; return percent }
            """,
        )

        assertEquals(listOf(RuleIds.RAW_VALUE to "50"), found)
    }

    @Test
    fun `N15 traces a raw number through remember at a numeric site and reports it once`() {
        // test input
        val found = combined(
            """
            import androidx.compose.runtime.remember

            @Composable fun a(): Shape { val percent = remember { 50 }; return RoundedCornerShape(percent) }
            @Composable fun b(): Shape = RoundedCornerShape(remember { 40 })
            @Composable fun c(): Shape = RoundedCornerShape(remember { 0 })
            """,
        )

        assertEquals(listOf(RuleIds.RAW_VALUE to "50", RuleIds.RAW_VALUE to "40"), found)
    }

    @Test
    fun `N23 still judges Compose names that come in through star imports`() {
        // test input: Compose's packages imported whole, so no explicit import names Text or padding
        val file = parse(
            """
            import androidx.compose.foundation.layout.*
            import androidx.compose.material3.*
            import androidx.compose.runtime.Composable
            import androidx.compose.ui.Modifier

            @Composable
            fun Greeting() {
                Text("Hello", Modifier.padding(brandGap()))
            }
            """.trimIndent(),
        )

        assertEquals(listOf("\"Hello\""), HardcodedTextAnalyzer.analyze(file).map { it.element.text })
        assertEquals(listOf("brandGap()"), TokenUseAnalyzer.analyze(file, settings).map { it.element.text })
    }
}
