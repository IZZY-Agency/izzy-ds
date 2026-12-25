package agency.izzy.ds.rules

import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals
import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively

/**
 * A bare read of a parameter or a local is that declaration, whatever else has its name (issue #102). A name that neither has
 * is proven by the file's other declarations of it, all of them. All inputs are test inputs; what each reads was asked of
 * Kotlin's own compiler (2.4.21).
 */
class ScopeTest {
    private val settings = TokenSettings(setOf("DsSpace.inlineMd"), emptySet())

    private fun found(code: String): List<String> {
        val file = parse(code)
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, code)
        return assertTimeoutPreemptively<List<Violation>>(Duration.ofSeconds(10)) { TokenUseAnalyzer.analyze(file, settings) }.map { it.element.text }
    }

    /** Each code of [rows] gives its findings; only the rows that do not are shown. */
    private fun assertEach(vararg rows: Pair<String, List<String>>) {
        val wrong = rows.map { (code, _) -> code to found(code) }.filter { it !in rows }
        assertEquals(rows.filter { (code, _) -> wrong.any { it.first == code } }, wrong)
    }

    @Test
    fun `a value in one function says nothing about its name in another`() = assertEach(
        "fun a(gap: Dp) = Modifier.padding(gap)\nfun b() { val gap = brandGap()\nModifier.size(gap) }" to listOf("gap"),
        "fun a() { val gap = DsSpace.inlineMd\nModifier.padding(gap) }\nfun b() { val gap = brandGap() }" to emptyList(),
        "fun a(gap: Dp) = Modifier.padding(gap)\nclass Panel { var gap = 0 }" to emptyList(),
        "fun a(gap: Dp) = Modifier.padding(gap)\nfun gap() = brandGap()" to emptyList(),
        "fun a(style: Style) = Modifier.padding(style.gap)\nval style = brandStyle()" to emptyList(),
        "class Panel { val gap = brandGap()\nfun a(gap: Dp) = Modifier.padding(gap)\nfun b() = Modifier.size(gap) }" to listOf("gap"),
        "class Panel(val gap: Dp) { fun a() = Modifier.padding(gap).size(this.gap) }\nfun b() { val gap = brandGap() }" to emptyList(),
        "$TOKEN\nfun a() = Modifier.padding(inlineMd)\nfun b(inlineMd: Dp) {}\nfun c() { val inlineMd = brandGap() }" to emptyList(),
        // Read where it is unknown, it is still found.
        "fun a(gap: Dp) {}\nfun b() { val gap = brandGap()\nModifier.padding(gap) }" to listOf("gap"),
        "fun a(gap: Dp) {}\nfun b() = Modifier.padding(gap)" to listOf("gap"),
        "$TOKEN\nfun a() { val inlineMd = brandGap()\nModifier.padding(inlineMd) }" to listOf("inlineMd"),
        "fun a(gap: Dp) { run { val gap = brandGap()\nModifier.padding(gap) } }" to listOf("gap"),
        "fun a() { val gap = brandGap()\nrun { val gap = DsSpace.inlineMd\nModifier.padding(gap) } }" to emptyList(),
    )

    @Test
    fun `a parameter or a local is read wherever Kotlin sees it`() = VISIBLE.forEach { code ->
        assertEquals(emptyList(), found("$ELSEWHERE\n$code"), code)
    }

    @Test
    fun `a name is not read where Kotlin does not see it yet, or any more`() = OUT_OF_SIGHT.forEach { code ->
        assertEquals(listOf("gap"), found("$ELSEWHERE\n$code"), code)
    }

    @Test
    fun `a parameter or a local comes before every receiver`() = assertEach(
        "$ELSEWHERE\nfun a(style: Style, gap: Dp) = with(style) { Modifier.padding(gap) }" to emptyList(),
        "$ELSEWHERE\nfun a(style: Style) { val gap = DsSpace.inlineMd\nwith(style) { Modifier.padding(gap) } }" to emptyList(),
        "$ELSEWHERE\nclass Panel(gap: Dp) { val m = with(style) { Modifier.padding(gap) } }" to emptyList(),
        "$ELSEWHERE\nclass Panel(val gap: Dp, val m: Modifier = with(style) { Modifier.padding(gap) })" to emptyList(),
        // A member of an object or class that is declared under the local, too.
        "fun a(gap: Dp) = object : Panel { override val gap = brandGap()\nfun b() = Modifier.padding(gap) }" to emptyList(),
        "fun a(gap: Dp) { class Panel { val gap = brandGap()\nfun b() = Modifier.padding(gap) } }" to emptyList(),
        "fun a() { val gap = brandGap()\nval on = object { val gap = DsSpace.inlineMd\nfun b() = Modifier.padding(gap) } }" to listOf("gap"),
    )

    @Test
    fun `where a binding does not come first, every declaration of the name counts`() = assertEach(
        // A `val` of a constructor is a member in the class's body: `style.gap` is read.
        "$ELSEWHERE\nclass Panel(val gap: Dp) { val m = with(style) { Modifier.padding(gap) } }" to listOf("gap"),
        "class Style(val gap: Dp)\nclass Panel(val gap: Dp) { val m = with(style) { Modifier.padding(gap) } }" to emptyList(),
        // The lambda's own `it` is read.
        "fun a() { val it = brandGap()\nlistOf(gaps).map { Modifier.padding(it) } }" to listOf("it"),
        "fun a(it: Dp) = listOf(gaps).map { Modifier.padding(it) }" to emptyList(),
    )

    @Test
    fun `this is never a parameter or a local`() = assertEach(
        "class Panel(gap: Dp) { val gap = brandGap(gap)\nfun a() = Modifier.padding(this.gap) }" to listOf("this.gap"),
        "class Panel { val gap = brandGap()\nfun a(gap: Dp) = Modifier.padding(this.gap) }" to listOf("this.gap"),
        "class Panel { val gap = DsSpace.inlineMd\nfun a() { val gap = brandGap()\nModifier.padding(this.gap) } }" to emptyList(),
    )

    @Test
    fun `a constructor parameter that a supertype can have passes after the construction`() = assertEach(
        "class Panel(gap: Dp) : Base(gap) { fun a() = Modifier.padding(gap) }" to emptyList(),
    )

    @Test
    fun `many scopes of one name are searched once each`() {
        val functions = (0 until 4_000).joinToString("\n") {
            "fun f$it(gap: Dp) { Modifier.padding(gap)\nrun { val gap = DsSpace.inlineMd\nModifier.size(gap) } }"
        }
        assertEquals(emptyList(), found(functions))
        val unseen = (0 until 4_000).joinToString("\n") { "fun f$it() { Modifier.padding(gap)\nval gap = DsSpace.inlineMd }" }
        assertEquals(4_000, found("$ELSEWHERE\n$unseen").size)
    }

    private companion object {
        const val TOKEN = "import com.example.ds.DsSpace.inlineMd"

        /** A value of the name that is unknown: it decides wherever no parameter or local has the name. */
        const val ELSEWHERE = "class Style { val gap = brandGap() }"

        /** Each reads `gap`, a parameter or a token, in a place of its own. */
        val VISIBLE = listOf(
            "fun a(gap: Dp, b: Any = Modifier.padding(gap)) {}",
            "val f = fun(gap: Dp) = Modifier.padding(gap)",
            "val f = { gap: Dp -> Modifier.padding(gap) }",
            "val f = { (gap, n): Pair<Dp, Int> -> Modifier.padding(gap) }",
            "fun a() { fun b(gap: Dp) { listOf(1).forEach { Modifier.padding(gap) } } }",
            "fun a() { val (gap, n) = DsSpace.inlineMd\nif (n) { Modifier.padding(gap) } }",
            "fun a(all: List<Dp>) { for (gap in all) Modifier.padding(gap) }",
            "fun a(all: List<Pair<Dp, Dp>>) { for ((gap, n) in all) { Modifier.padding(gap) } }",
            "fun a() { when (val gap = DsSpace.inlineMd) { else -> Modifier.padding(gap) } }",
            "fun a() { try { b() } catch (gap: Gap) { Modifier.padding(gap) } }",
            "fun a() { do { val gap = DsSpace.inlineMd } while (b(Modifier.padding(gap))) }",
            "fun a() { val gap = DsSpace.inlineMd\nval on = object : Click { override fun go() { Modifier.padding(gap) } } }",
            "fun a() { val gap = DsSpace.inlineMd\nclass Inside { val m = Modifier.padding(gap) } }",
            "class A(gap: Dp) { val m = Modifier.padding(gap)\ninit { Modifier.size(gap) } }",
            "class A(gap: Dp) { val m by lazy { Modifier.padding(gap) } }",
            "class A(gap: Dp) { val on = object : Click { override fun go() { Modifier.padding(gap) } } }",
            "class A(gap: Dp) : B(Modifier.padding(gap))",
            "class A(gap: Dp, val m: Modifier = Modifier.padding(gap))",
            "class A(val gap: Dp, val m: Modifier = Modifier.padding(gap)) { fun b() {} }",
            "class A { constructor(gap: Dp) : this(Modifier.padding(gap)) { Modifier.size(gap) } }",
            "class A { var m: Dp = DsSpace.inlineMd\nset(gap) { Modifier.padding(gap) } }",
        )

        /** Each has a `gap` that is allowed, and reads the name out of its sight. */
        val OUT_OF_SIGHT = listOf(
            "fun a(m: Modifier = Modifier.padding(gap), gap: Dp) {}",
            "class A(m: Modifier = Modifier.padding(gap), gap: Dp)",
            "class A(val m: Modifier = Modifier.padding(gap), val gap: Dp)",
            "class A { constructor(m: Modifier = Modifier.padding(gap), gap: Dp) }",
            "fun a() { Modifier.padding(gap)\nval gap = DsSpace.inlineMd }",
            "fun a() { run { val gap = DsSpace.inlineMd }\nModifier.padding(gap) }",
            "fun a() { for (gap in b(Modifier.padding(gap))) {} }",
            "class A(gap: Dp) { fun a() = Modifier.padding(gap) }",
            "class A(gap: Dp) { val m get() = Modifier.padding(gap) }",
            "class A(gap: Dp) { class B { val m = Modifier.padding(gap) } }",
            "class A(gap: Dp) { constructor() : this(b(Modifier.padding(gap))) }",
            "fun a(f: (gap: Dp) -> Unit) = Modifier.padding(gap)",
        )
    }
}
