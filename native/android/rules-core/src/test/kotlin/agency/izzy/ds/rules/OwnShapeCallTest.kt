package agency.izzy.ds.rules

import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals

/** Calls to the file's own shape functions and classes: which arguments and defaults count. Each input is a test input. */
class OwnShapeCallTest {
    private val settings = TokenSettings(setOf("DsRadius.control", "DsRadius.card"), emptySet())

    private val imports = """
        import androidx.compose.foundation.shape.RoundedCornerShape
        import androidx.compose.ui.graphics.RectangleShape
        import androidx.compose.ui.graphics.Shape
    """.trimIndent()

    /** Both rules' findings on [code], as `rule text`; a run that does not end fails after ten seconds. */
    private fun found(code: String): List<String> {
        val file = parse(imports + "\n" + code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse: $code")
        return assertTimeoutPreemptively<List<Violation>>(Duration.ofSeconds(10)) {
            RawValueAnalyzer.analyze(file) + TokenUseAnalyzer.analyze(file, settings)
        }.sortedBy { it.element.textRange.startOffset }
            .map { (if (it.ruleId == RuleIds.RAW_VALUE) "raw " else "token ") + it.element.text }
    }

    private fun assertEach(rows: List<Pair<String, List<String>>>) = assertEquals(rows, rows.map { (code, _) -> code to found(code) })

    @Test
    fun `a default that calls its own function comes to an end`() = assertEach(
        listOf(
            "fun ticket(base: Shape = ticket(RectangleShape)): Shape = base\nfun a() = Modifier.clip(ticket(RectangleShape))" to emptyList(),
            "fun ticket(base: Shape = ticket(RectangleShape)): Shape = base\nfun a() = Modifier.clip(ticket())" to emptyList(),
            "fun ticket(base: Shape = ticket()): Shape = base\nfun a() = Modifier.clip(ticket())" to emptyList(),
            "fun ticket(base: Shape = stub()): Shape = base\nfun stub(base: Shape = ticket()): Shape = base\nfun a() = Modifier.clip(ticket())" to emptyList(),
            "fun ticket(): Shape = stub()\nfun stub(): Shape = ticket()\nfun a() = Modifier.clip(ticket())" to listOf("token ticket()"),
            "class Ticket(val base: Shape = Ticket(RectangleShape)) : Shape\nfun a() = Modifier.clip(Ticket(RectangleShape))" to emptyList(),
            "class Ticket(val base: Shape = Ticket()) : Shape\nfun a() = Modifier.clip(Ticket())" to emptyList(),
        ),
    )

    @Test
    fun `a default counts only for the parameter a call leaves out`() = assertEach(
        listOf(
            "fun ticket(r: Dp = brandGap()): Shape = RoundedCornerShape(r)\nfun a() = Modifier.clip(ticket(DsRadius.control))" to emptyList(),
            "fun ticket(r: Dp = brandGap()): Shape = RoundedCornerShape(r)\nfun a() = Modifier.clip(ticket(r = DsRadius.control))" to emptyList(),
            "fun ticket(r: Dp = brandGap()): Shape = RoundedCornerShape(r)\nfun a() = Modifier.clip(ticket())" to listOf("token brandGap()"),
            "fun ticket(r: Dp = brandGap(), s: Dp = DsRadius.card): Shape = RoundedCornerShape(r)\nfun a() = Modifier.clip(ticket(s = DsRadius.card))" to
                listOf("token brandGap()"),
        ),
    )

    @Test
    fun `of several overloads every default counts`() = assertEach(
        listOf(
            "fun ticket(r: Dp): Shape = RoundedCornerShape(r)\nfun ticket(r: Dp, s: Dp = brandGap()): Shape = RoundedCornerShape(r, s, r, s)\nfun a() = Modifier.clip(ticket(DsRadius.control))" to
                listOf("token brandGap()"),
            "fun ring(r: Dp): Shape = RoundedCornerShape(r)\nfun ring(r: Int, s: Int = 24): Shape = RoundedCornerShape(r, s, r, s)\nobject Ticket : Shape by ring(0)\nfun a() = Modifier.clip(Ticket)" to
                listOf("token Ticket"),
            "class Ring(r: Dp) : Shape { constructor(r: Int, s: Int = 24) : this(DsRadius.card) }\nfun a() = Modifier.clip(Ring(0))" to listOf("token Ring(0)"),
        ),
    )

    @Test
    fun `a shape that delegates is judged by its delegate`() = assertEach(
        listOf(
            "object Ticket : Shape by RoundedCornerShape(DsRadius.control)\nfun a() = Modifier.clip(Ticket)" to emptyList(),
            "class Ticket(base: Shape) : Shape by base\nfun a() = Modifier.clip(Ticket(RectangleShape))" to emptyList(),
            "class Ticket(r: Dp) : Shape by RoundedCornerShape(r)\nfun a() = Modifier.clip(Ticket(DsRadius.control))" to emptyList(),
            "fun a() = Modifier.clip(object : Shape by RoundedCornerShape(DsRadius.control) {})" to emptyList(),
            "object Stub : Shape by RoundedCornerShape(DsRadius.control)\nobject Ticket : Shape by Stub\nfun a() = Modifier.clip(Ticket)" to emptyList(),
            // the amount is reported where it is written, an unknown shape at its use
            "object Ticket : Shape by RoundedCornerShape(8.dp)\nfun a() = Modifier.clip(Ticket)" to listOf("raw 8.dp"),
            "object Ticket : Shape by brandShape()\nfun a() = Modifier.clip(Ticket)" to listOf("token Ticket"),
            "class Ticket(r: Dp) : Shape by brandShape(r)\nfun a() = Modifier.clip(Ticket(DsRadius.control))" to listOf("token Ticket(DsRadius.control)"),
            "class Ticket(base: Shape) : Shape by base\nfun a() = Modifier.clip(Ticket(brandShape()))" to listOf("token brandShape()"),
            // two that delegate to each other hold no shape
            "object Stub : Shape by Ticket\nobject Ticket : Shape by Stub\nfun a() = Modifier.clip(Ticket)" to listOf("token Ticket"),
        ),
    )

    @Test
    fun `many calls share the judgment of the defaults they use`() {
        // test input: each helper's default calls the one before it, and each is used once at a site and once in a val
        val n = 4_000
        val helpers = "fun f0(s: Shape = RectangleShape): Shape = s\n" + (1..n).joinToString("\n") { "fun f$it(s: Shape = f${it - 1}()): Shape = s" }
        val sites = (0..n).joinToString("\n") { "fun a$it() { Modifier.clip(f$it()); val s$it = f$it(); Modifier.clip(s$it) }" }

        assertEquals(emptyList(), found("$helpers\n$sites"))
        assertEquals(listOf("raw 8.dp"), found("$helpers\n$sites".replace("s: Shape = RectangleShape", "s: Shape = RoundedCornerShape(8.dp)")))
    }

    @Test
    fun `many calls share one walk of a long chain of aliases`() {
        // test input: r0 is a token, each r(i) names r(i-1), and every call names the last
        val n = 20_000
        val chain = (1..n).joinToString("\n") { "val r$it = r${it - 1}" }
        val calls = (1..n).joinToString("\n") { "Card(shape = ticket(r$n)) {}" }

        assertEquals(emptyList(), found("fun ticket(r: Dp): Shape = RoundedCornerShape(r)\nfun a() {\nval r0 = DsRadius.control\n$chain\n$calls\n}"))
    }
}
