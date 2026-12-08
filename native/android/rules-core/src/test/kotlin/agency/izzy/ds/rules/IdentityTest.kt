package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * The symbol half of a finding's baseline identity: two declarations that can both exist in one file must not share
 * it, or a finding accepted for one is inherited by the other.
 */
class IdentityTest {
    private fun symbols(code: String): List<String?> {
        val file = parse(code)
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        return RawValueAnalyzer.analyze(file).map { it.symbol }
    }

    @Test
    fun `tells overloads apart by receiver and parameter types`() {
        // test input
        val code = """
            fun String.pad() = 12.dp
            fun Int.pad() = 12.dp
            fun pad(gap: Int) = 12.dp
            fun pad(gap: String) = 12.dp
            fun pad(gap: String?, other: Int) = 12.dp
            fun pad(vararg gaps: Int) = 12.dp
            fun <T : CharSequence> T.trim() = 12.dp
            fun <T : Number> T.trim() = 12.dp
            fun <T> T.wrap() where T : Number, T : Comparable<T> = 12.dp
        """.trimIndent()

        assertEquals(
            listOf(
                "(String).pad()",
                "(Int).pad()",
                "pad(Int)",
                "pad(String)",
                "pad(String?,Int)",
                "pad(vararg:Int)",
                "(T).trim<T:CharSequence>()",
                "(T).trim<T:Number>()",
                "(T).wrap<T>()where(T:Number,T:Comparable<T>)",
            ),
            symbols(code),
        )
    }

    @Test
    fun `keeps an extension apart from a member of a nested class of the same name`() {
        // test input
        val code = """
            class Sheet {
                class Row { fun pad() = 12.dp }
                fun Row.pad() = 12.dp
            }
        """.trimIndent()

        assertEquals(listOf("Sheet.Row.pad()", "Sheet.(Row).pad()"), symbols(code))
    }

    @Test
    fun `tells a getter from a setter and extension properties from each other`() {
        // test input
        val code = """
            var gap: Dp = DsSpace.small
                get() = field + 12.dp
                set(value) { field = value + 12.dp }
            val String.inset get() = 12.dp
            val Int.inset get() = 12.dp
        """.trimIndent()

        assertEquals(listOf("gap.<get>", "gap.<set>", "(String).inset.<get>", "(Int).inset.<get>"), symbols(code))
    }

    @Test
    fun `tells secondary constructors apart and leaves the primary one out`() {
        // test input
        val code = """
            class A(val d: Dp = 1.dp)
            class B {
                constructor(e: Dp = 2.dp)
                constructor(e: Dp = 2.dp, n: Int) { val f = 3.dp }
            }
        """.trimIndent()

        assertEquals(listOf("A.d", "B.<init>(Dp).e", "B.<init>(Dp,Int).e", "B.<init>(Dp,Int).f"), symbols(code))
    }

    @Test
    fun `tells anonymous objects under one declaration apart`() {
        // test input
        val code = """
            val spacers = listOf(
                object : Spacer { override fun gap() = 12.dp },
                object : Spacer { override fun gap() = 12.dp },
                object : Divider() { override fun gap() = 12.dp },
                object { fun gap() = 12.dp },
                object : Spacer {
                    val inner = object : Spacer { override fun gap() = 12.dp }
                    override fun gap() = 12.dp
                },
            )
            fun register(into: Registry) {
                into.add(object : Spacer { override fun gap() = 12.dp })
                into.add(object : Spacer { override fun gap() = 12.dp })
            }
        """.trimIndent()

        assertEquals(
            listOf(
                "spacers.<object:Spacer>.gap()",
                "spacers.<object:Spacer>#1.gap()",
                "spacers.<object:Divider>.gap()",
                "spacers.<object>.gap()",
                "spacers.<object:Spacer>#2.inner.<object:Spacer>.gap()",
                "spacers.<object:Spacer>#2.gap()",
                "register(Registry).<object:Spacer>.gap()",
                "register(Registry).<object:Spacer>#1.gap()",
            ),
            symbols(code),
        )
    }

    @Test
    fun `tells overloads apart by their context receivers`() {
        // test input: compiles with -Xcontext-receivers
        val code = """
            context(Logger) fun log() = 12.dp
            context (Tracer) fun log() = 12.dp
        """.trimIndent()

        assertEquals(listOf("context(Logger)log()", "context(Tracer)log()"), symbols(code))
    }

    @Test
    fun `ignores how a signature is laid out`() {
        // test input
        val code = """
            fun /* ext */ Map< String , List<Dp?> >.pad(
                gap : /* px */ Int,
                rows: List< * >,
            ) = 12.dp
        """.trimIndent()

        assertEquals(listOf("(Map<String,List<Dp?>>).pad(Int,List<*>)"), symbols(code))
    }

    @Test
    fun `changes no identity when an unrelated declaration is added above`() {
        // test input
        val code = """
            fun String.pad() = 12.dp
            val spacer = object : Spacer { override fun gap() = 12.dp }
            class B { constructor(e: Dp = 2.dp) }
        """.trimIndent()
        val unrelated = """
            fun unrelated() = object : Spacer { override fun gap() = 4.dp }
        """.trimIndent()

        assertEquals(symbols(code), symbols("$unrelated\n$code").drop(1))
    }
}
