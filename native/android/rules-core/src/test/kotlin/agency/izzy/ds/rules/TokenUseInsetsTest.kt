package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * `DsTokenUse` and system insets (issue 176): in a spacing position an inset read at run time is accepted, alone or
 * beside a token. The types are read from syntax alone, so each thing the rule can tell has a test, and so does what
 * it cannot.
 */
class TokenUseInsetsTest {
    // Bare names, as Task 8 writes them (test input).
    private val settings = TokenSettings(
        registrySymbols = setOf("DsSpace.stackXl", "DsSpace.insetScreen", "DsRadius.control"),
        aliasSymbols = emptySet(),
    )

    private fun parsed(code: String) = parse(code.trimIndent()).also { file ->
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
    }

    private fun flagged(code: String): List<String> =
        TokenUseAnalyzer.analyze(parsed(code), settings).map { it.element.text }

    private fun raw(code: String): List<String> = RawValueAnalyzer.analyze(parsed(code)).map { it.element.text }

    @Test
    fun `accepts the insets of a PaddingValues added to a token, the case of issue 176`() {
        // test input
        val code = """
            import androidx.compose.foundation.layout.PaddingValues
            import androidx.compose.foundation.layout.calculateEndPadding
            import androidx.compose.foundation.layout.calculateStartPadding

            @Composable fun Services(direction: LayoutDirection) {
                Scaffold { bars ->
                    LazyColumn(
                        contentPadding = PaddingValues(
                            start = bars.calculateStartPadding(direction) + DsSpace.insetScreen,
                            top = bars.calculateTopPadding() + DsSpace.stackXl,
                            end = bars.calculateEndPadding(direction) + DsSpace.insetScreen,
                            bottom = bars.calculateBottomPadding() + DsSpace.stackXl,
                        ),
                    ) {}
                }
            }
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `accepts every padding read, alone, on either side of a token, in each spacing position`() {
        // test input
        val code = """
            import androidx.compose.foundation.layout.calculateStartPadding as startOf

            @Composable fun A(bars: PaddingValues, more: PaddingValues?, direction: LayoutDirection) {
                Box(Modifier.padding(start = bars.calculateLeftPadding(direction), end = bars.calculateRightPadding(direction)))
                Box(Modifier.padding(top = DsSpace.stackXl + bars.calculateTopPadding(), start = bars.startOf(direction)))
                Box(Modifier.absolutePadding(top = bars.calculateTopPadding() - DsSpace.stackXl).offset(y = -bars.calculateTopPadding()))
                Box(Modifier.height(bars.calculateTopPadding()).padding(more?.calculateTopPadding() ?: DsSpace.stackXl))
                Column(verticalArrangement = Arrangement.spacedBy(bars.calculateBottomPadding() + DsSpace.stackXl)) {}
                val top = bars.calculateTopPadding()
                val held = remember(bars) { bars.calculateTopPadding() + DsSpace.stackXl }
                Box(Modifier.padding(top = top + DsSpace.stackXl, bottom = held))
            }
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `accepts the values read from a WindowInsets, as PaddingValues and as pixels turned into Dp`() {
        // test input: the two ways Compose gives for an inset to become a Dp, `asPaddingValues` and `Density.toDp`
        val code = """
            import androidx.compose.foundation.layout.WindowInsets
            import androidx.compose.foundation.layout.asPaddingValues
            import androidx.compose.foundation.layout.systemBars

            @Composable fun A(insets: WindowInsets, density: Density, direction: LayoutDirection) {
                val bars = WindowInsets.systemBars
                val padding = bars.asPaddingValues()
                LazyColumn(contentPadding = insets.asPaddingValues()) {}
                LazyColumn(contentPadding = bars.only(WindowInsetsSides.Top).asPaddingValues(density)) {}
                Box(Modifier.padding(top = WindowInsets.systemBars.asPaddingValues().calculateTopPadding() + DsSpace.stackXl))
                Box(Modifier.padding(top = insets.asPaddingValues().calculateTopPadding() + DsSpace.stackXl))
                Box(Modifier.padding(top = padding.calculateTopPadding() + DsSpace.stackXl))
                Box(Modifier.padding(top = with(density) { insets.getTop(this).toDp() } + DsSpace.stackXl))
                Box(Modifier.padding(bottom = with(density) { insets.getBottom(this).toDp() + DsSpace.stackXl }))
                Box(Modifier.padding(start = density.run { insets.getLeft(this, direction).toDp() }))
                with(LocalDensity.current) {
                    val right = insets.getRight(this, direction)
                    Box(Modifier.padding(end = right.toDp() + DsSpace.stackXl))
                }
            }
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `a literal beside an inset is DsRawValue's finding, and only the literal`() {
        // test input
        val code = """
            @Composable fun A(bars: PaddingValues, insets: WindowInsets, density: Density) {
                Box(Modifier.padding(top = bars.calculateTopPadding() + 8.dp))
                Box(Modifier.padding(top = with(density) { insets.getTop(this).toDp() + 9.dp }))
            }
        """

        assertEquals(listOf("8.dp", "9.dp"), raw(code))
        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `an arbitrary expression beside an inset is still a finding, with the same message`() {
        // test input
        val code = """
            @Composable fun A(bars: PaddingValues, insets: WindowInsets, density: Density) {
                Box(Modifier.padding(top = bars.calculateTopPadding() + brandGap()))
                Box(Modifier.padding(top = maxOf(bars.calculateTopPadding(), DsSpace.stackXl)))
                Box(Modifier.padding(top = with(density) { insets.getTop(this).toDp() + brandGap() }))
                Box(Modifier.padding(top = with(density) { brandPixels().toDp() }))
                Box(Modifier.padding(top = with(density) { DsSpace.stackXl.toPx().toDp() }))
                Box(Modifier.padding(top = bars.calculateTopPadding().coerceAtLeast(DsSpace.stackXl)))
            }
        """

        assertEquals(
            listOf(
                "brandGap()",
                "maxOf(bars.calculateTopPadding(), DsSpace.stackXl)",
                "brandGap()",
                "with(density) { brandPixels().toDp() }",
                "with(density) { DsSpace.stackXl.toPx().toDp() }",
                "bars.calculateTopPadding().coerceAtLeast(DsSpace.stackXl)",
            ).map { "Use a registry token for 'top' (found '$it')" },
            TokenUseAnalyzer.analyze(parsed(code), settings).map { it.message },
        )
    }

    @Test
    fun `an inset in anything but a sum is reported as the whole expression, never the inset alone`() {
        // test input: a product or a maximum is the app's own amount, so it is judged as any other expression is;
        // the literal inside is DsRawValue's as everywhere
        val code = """
            @Composable fun A(bars: PaddingValues) {
                Box(Modifier.padding(top = bars.calculateTopPadding() * 2))
                Box(Modifier.padding(top = max(bars.calculateTopPadding(), 8.dp)))
            }
        """

        assertEquals(listOf("bars.calculateTopPadding() * 2", "max(bars.calculateTopPadding(), 8.dp)"), flagged(code))
        assertEquals(listOf("8.dp"), raw(code))
    }

    @Test
    fun `an inset where no spacing goes is still a finding`() {
        // test input: a corner, an elevation, a border and a line are design values of their own
        val code = """
            @Composable fun A(bars: PaddingValues) {
                val top = bars.calculateTopPadding()
                Box(Modifier.clip(RoundedCornerShape(bars.calculateTopPadding())).shadow(bars.calculateBottomPadding()))
                Card(elevation = top) {}
                HorizontalDivider(thickness = top)
                Box(Modifier.padding(top))
            }
        """

        assertEquals(listOf("bars.calculateTopPadding()", "bars.calculateBottomPadding()", "top", "top"), flagged(code))
    }

    @Test
    fun `a member of that name on a type the file tells is another one is a finding`() {
        // test input: a declared type, a built value, an object, a class's own `this`, another library's names
        val declared = """
            class Bars { fun calculateTopPadding(): Dp = brandGap() }
            object Edge { fun calculateTopPadding(): Dp = brandGap() }
            class Sheet {
                fun calculateTopPadding(): Dp = brandGap()
                fun a() = Modifier.padding(this.calculateTopPadding())
                fun b() = Modifier.padding(calculateTopPadding())
            }
            fun load(): Bars = Bars()
            fun c(typed: Bars) = Modifier.padding(typed.calculateTopPadding())
            fun d() { val built = Bars(); Modifier.padding(built.calculateTopPadding()) }
            fun e() { val copy = load(); val again = copy; Modifier.padding(again.calculateTopPadding()) }
            fun f() = Modifier.padding(Edge.calculateTopPadding())
            fun g(other: ForeignBars?) = Modifier.padding(other!!.calculateTopPadding())
            fun ForeignBars.h() = Modifier.padding(this.calculateTopPadding())
            fun i(view: View, density: Density) = Modifier.padding(with(density) { view.getTop(this).toDp() })
        """
        val imported = """
            import com.example.layout.PaddingValues
            import com.example.layout.calculateEndPadding

            fun a(bars: PaddingValues) = Modifier.padding(bars.calculateTopPadding())
            fun b(bars: androidx.compose.foundation.layout.PaddingValues) = Modifier.padding(bars.calculateEndPadding(x))
        """

        assertEquals(
            listOf(
                "this.calculateTopPadding()", "calculateTopPadding()", "typed.calculateTopPadding()",
                "built.calculateTopPadding()", "again.calculateTopPadding()", "Edge.calculateTopPadding()",
                "other!!.calculateTopPadding()", "this.calculateTopPadding()", "with(density) { view.getTop(this).toDp() }",
            ),
            flagged(declared),
        )
        assertEquals(listOf("bars.calculateTopPadding()", "bars.calculateEndPadding(x)"), flagged(imported))
    }

    @Test
    fun `a call with other arguments than Compose's is another function`() {
        // test input
        val code = """
            fun a(bars: PaddingValues) = Modifier.padding(bars.calculateTopPadding(brandGap()))
            fun b(insets: WindowInsets, d: Density) = Modifier.padding(with(d) { insets.getTop().toDp() })
        """

        assertEquals(
            listOf("bars.calculateTopPadding(brandGap())", "with(d) { insets.getTop().toDp() }"),
            flagged(code),
        )
    }

    @Test
    fun `insets the app builds itself are no system inset`() {
        // test input: `WindowInsets(…)` holds the app's own amounts, which no other site judges
        val code = """
            @Composable fun A() {
                val own = WindowInsets(top = brandGap())
                LazyColumn(contentPadding = own.asPaddingValues()) {}
                Box(Modifier.padding(top = own.only(WindowInsetsSides.Top).asPaddingValues().calculateTopPadding()))
            }
        """

        assertEquals(
            listOf(
                "own.asPaddingValues()",
                "own.only(WindowInsetsSides.Top).asPaddingValues().calculateTopPadding()",
            ),
            flagged(code),
        )
    }

    @Test
    fun `accepts a type the file tells is a PaddingValues or a WindowInsets`() {
        // test input: nullable, qualified, aliased, a subtype, a bound, the receiver of an extension
        val code = """
            import androidx.compose.foundation.layout.PaddingValues as Pad

            typealias Bars = Pad
            class Gutter(top: Dp) : Pad { }
            fun a(bars: Pad?) = Modifier.padding(bars!!.calculateTopPadding())
            fun b(bars: androidx.compose.foundation.layout.PaddingValues.Absolute) = Modifier.padding(bars.calculateTopPadding())
            fun c(bars: Bars, gutter: Gutter) = Modifier.padding(top = bars.calculateTopPadding(), bottom = gutter.calculateTopPadding())
            fun <T : Pad> d(bars: T) = Modifier.padding(bars.calculateTopPadding())
            fun Pad.e() = Modifier.padding(top = this.calculateTopPadding(), bottom = calculateBottomPadding() + DsSpace.stackXl)
            fun f(insets: MutableWindowInsets) = Modifier.padding(insets.asPaddingValues())
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `accepts the member on a value whose type the file does not tell`() {
        // test input: without types, a lambda's parameter, another object's property and a call of another file are
        // read by the member's name alone, so ForeignScaffold's `bars` passes even if it is no PaddingValues
        val code = """
            @Composable fun A(state: UiState) {
                ForeignScaffold { bars -> Box(Modifier.padding(bars.calculateTopPadding())) }
                ForeignScaffold { Box(Modifier.padding(it.calculateTopPadding())) }
                Box(Modifier.padding(top = state.bars.calculateTopPadding(), bottom = rememberBars().calculateBottomPadding()))
                Box(Modifier.padding(ButtonDefaults.ContentPadding.calculateTopPadding()).padding(ScreenPadding.calculateTopPadding()))
            }
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `a var tells its type but not its value`() {
        // test input: `bars` stays a PaddingValues whatever is assigned; `top` may hold any number by the time it is read
        val code = """
            fun a(insets: WindowInsets, density: Density) {
                var bars = insets.asPaddingValues()
                var top = insets.getTop(density)
                top = brandPixels()
                Modifier.padding(bars.calculateTopPadding())
                Modifier.padding(with(density) { top.toDp() })
            }
        """

        assertEquals(listOf("with(density) { top.toDp() }"), flagged(code))
    }

    @Test
    fun `a value that names itself is no inset`() {
        // test input
        val code = """
            class Cycle {
                val a = b
                val b = a
                fun f() = Modifier.padding(a.calculateTopPadding())
            }
            interface Loop : Loop
            fun g(loop: Loop) = Modifier.padding(loop.calculateTopPadding())
        """

        assertEquals(listOf("a.calculateTopPadding()", "loop.calculateTopPadding()"), flagged(code))
    }
}
