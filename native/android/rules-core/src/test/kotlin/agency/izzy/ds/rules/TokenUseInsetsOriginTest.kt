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
    fun `every operand of an insets operator is judged, and a typed binding's initializer`() {
        // test input
        val code = """
            fun a(insets: WindowInsets) = Modifier.padding(insets.add(WindowInsets(top = 24)).asPaddingValues())
            fun b(insets: WindowInsets) = Modifier.padding(insets.union(WindowInsets(top = 24)).asPaddingValues())
            fun c(insets: WindowInsets) = Modifier.padding(insets.exclude(WindowInsets(top = 24)).asPaddingValues())
            fun d() { val own: WindowInsets = WindowInsets(top = 24); Modifier.padding(own.asPaddingValues()) }
            fun e(own: WindowInsets = WindowInsets(top = 24)) = Modifier.padding(own.asPaddingValues())
            fun f() { val bars: PaddingValues = WindowInsets(top = 24).asPaddingValues(); Modifier.padding(bars.calculateTopPadding()) }
            class G { val own get() = WindowInsets(top = 24); fun g() = Modifier.padding(own.asPaddingValues()) }
            fun h(insets: WindowInsets) = Modifier.padding((if (large) insets else WindowInsets(top = 24)).asPaddingValues())
            fun i(insets: WindowInsets?) = Modifier.padding((insets ?: WindowInsets(top = 24)).asPaddingValues())
            fun j(insets: WindowInsets) = Modifier.padding(withGap(insets, 24).asPaddingValues())
            fun k() { val own by remember { mutableStateOf(WindowInsets(top = 24)) }; Modifier.padding(own.asPaddingValues()) }
            fun l() { val own = remember { mutableStateOf(WindowInsets(top = 24)) }; Modifier.padding(own.value.asPaddingValues()) }
            fun m() { val own: WindowInsets; own = WindowInsets(top = 24); Modifier.padding(own.asPaddingValues()) }
            object Own { val gap = WindowInsets(top = 24) }
            fun n() = Modifier.padding(Own.gap.asPaddingValues())
            fun o() = Modifier.padding(PaddingValues.Absolute(top = brandGap()).calculateTopPadding())
            fun p() = WindowInsets(top = 24).let { Modifier.padding(it.asPaddingValues()) }
            fun q() = WindowInsets(top = 24).let { own -> Modifier.padding(own.asPaddingValues()) }
        """

        assertEquals(
            listOf(
                "insets.add(WindowInsets(top = 24)).asPaddingValues()",
                "insets.union(WindowInsets(top = 24)).asPaddingValues()",
                "insets.exclude(WindowInsets(top = 24)).asPaddingValues()",
                "own.asPaddingValues()",
                "own.asPaddingValues()",
                "bars.calculateTopPadding()",
                "own.asPaddingValues()",
                "(if (large) insets else WindowInsets(top = 24)).asPaddingValues()",
                "(insets ?: WindowInsets(top = 24)).asPaddingValues()",
                "withGap(insets, 24).asPaddingValues()",
                "own.asPaddingValues()",
                "own.value.asPaddingValues()",
                "own.asPaddingValues()",
                "Own.gap.asPaddingValues()",
                "PaddingValues.Absolute(top = brandGap()).calculateTopPadding()",
                "it.asPaddingValues()",
                "own.asPaddingValues()",
            ),
            flagged(code),
        )
    }

    @Test
    fun `accepts operators, branches and bindings whose every part is an inset`() {
        // test input: a zero `WindowInsets(0)` adds no amount
        val code = """
            @Composable fun A(insets: WindowInsets, none: WindowInsets = WindowInsets(0, 0, 0, 0), density: Density) {
                val typed: WindowInsets = WindowInsets.systemBars
                val both = insets.add(WindowInsets.ime).union(typed).exclude(none)
                Modifier.padding(both.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal).asPaddingValues())
                Modifier.padding((if (typing) WindowInsets.ime else insets).asPaddingValues(density))
                Modifier.padding((insets ?: WindowInsets(0.dp)).asPaddingValues(LocalDensity.current))
                val state by viewModel.state.collectAsState()
                Modifier.padding(top = state.bars.calculateTopPadding(), bottom = barsOf(state).calculateBottomPadding())
                insets.let { Modifier.padding(it.asPaddingValues()) }
                Scaffold(contentWindowInsets = WindowInsets(top = 24)) { bars -> Modifier.padding(bars.calculateTopPadding()) }
            }
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `asPaddingValues is Compose's in a direct and in a chained call, or it is no inset`() {
        // test input
        val imported = """
            import com.example.layout.asPaddingValues

            fun a(insets: WindowInsets) = Modifier.padding(insets.asPaddingValues())
            fun b(insets: WindowInsets) = Modifier.padding(insets.asPaddingValues().calculateTopPadding())
        """
        val declared = """
            fun WindowInsets.asPaddingValues(): PaddingValues = brandPadding()
            fun a(insets: WindowInsets) = Modifier.padding(insets.asPaddingValues())
            fun b(insets: WindowInsets) = Modifier.padding(insets.asPaddingValues().calculateTopPadding())
        """
        val arity = """
            fun a(insets: WindowInsets, d: Density) = Modifier.padding(insets.asPaddingValues(d, brandGap()))
            fun b(insets: WindowInsets, d: Density) = Modifier.padding(insets.asPaddingValues(d, brandGap()).calculateTopPadding())
        """
        val operator = """
            fun WindowInsets.only(sides: Sides): WindowInsets = brandInsets()
            fun a(insets: WindowInsets) = Modifier.padding(insets.only(sides).asPaddingValues())
        """
        val direct = "insets.asPaddingValues()"

        assertEquals(listOf(direct, "$direct.calculateTopPadding()"), flagged(imported))
        assertEquals(listOf(direct, "$direct.calculateTopPadding()"), flagged(declared))
        assertEquals(
            listOf("insets.asPaddingValues(d, brandGap())", "insets.asPaddingValues(d, brandGap()).calculateTopPadding()"),
            flagged(arity),
        )
        assertEquals(listOf("insets.only(sides).asPaddingValues()"), flagged(operator))
    }

    @Test
    fun `a labelled this is judged by the owner its label names`() {
        // test input: a class, an extension's receiver and a scope function; a label of an unknown call stays unknown
        val code = """
            class FakeBars {
                fun calculateTopPadding(): Dp = brandGap()
                fun a() = Modifier.padding(this@FakeBars.calculateTopPadding())
            }
            fun FakeBars.b() = Modifier.padding(this@b.calculateTopPadding())
            fun c() = with(WindowInsets(top = 24)) { Modifier.padding(this@with.asPaddingValues()) }
            fun PaddingValues.d() = Column { Modifier.padding(this@d.calculateTopPadding()) }
            fun e() = ForeignScaffold { Modifier.padding(this@ForeignScaffold.calculateTopPadding()) }
        """

        assertEquals(
            listOf("this@FakeBars.calculateTopPadding()", "this@b.calculateTopPadding()", "this@with.asPaddingValues()"),
            flagged(code),
        )
    }

    @Test
    fun `an untyped factory of the file is an unknown receiver, which is accepted`() {
        // test input: name resolution the rules do not do (issue 102)
        val code = """
            class FakeBars { fun calculateTopPadding(): Dp = brandGap() }
            fun loadBars() = FakeBars()
            fun a() = Modifier.padding(loadBars().calculateTopPadding())
        """

        assertEquals(emptyList(), flagged(code))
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

    @Test
    fun `a type the file does not declare is unknown, and accepted as an untyped receiver is`() {
        // test input: ScreenPadding may implement PaddingValues in its own file
        val code = """
            import com.example.layout.ScreenPadding

            typealias Bars = ScreenPadding
            class Gutter(top: Dp) : ScreenPadding(top)
            fun a(bars: ScreenPadding) = Modifier.padding(bars.calculateTopPadding() + DsSpace.stackXl)
            fun b(bars: Bars?) = Modifier.padding(bars!!.calculateTopPadding())
            fun c(bars: Gutter) = Modifier.padding(bars.calculateTopPadding())
            fun ScreenPadding.d() = Modifier.padding(top = this.calculateTopPadding(), bottom = calculateBottomPadding())
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `a type the file declares with a read of its own is no inset`() {
        // test input: the body gives the app's own amount, with or without a supertype
        val code = """
            class Fixed : PaddingValues { override fun calculateTopPadding(): Dp = brandGap() }
            object Edge : ScreenPadding() { override fun calculateTopPadding(): Dp = brandGap() }
            class Lent(own: WindowInsets) : PaddingValues by PaddingValues.Absolute(brandGap())
            class Own : WindowInsets { override fun getTop(density: Density): Int = 24 }
            fun a(bars: Fixed) = Modifier.padding(bars.calculateTopPadding())
            fun b() = Modifier.padding(Edge.calculateTopPadding())
            fun c(bars: Lent) = Modifier.padding(bars.calculateTopPadding())
            fun d(insets: Own) = Modifier.padding(insets.asPaddingValues())
            fun e(action: () -> Unit) = Modifier.padding(action.calculateTopPadding())
        """

        assertEquals(
            listOf(
                "bars.calculateTopPadding()", "Edge.calculateTopPadding()", "bars.calculateTopPadding()",
                "insets.asPaddingValues()", "action.calculateTopPadding()",
            ),
            flagged(code),
        )
    }

    @Test
    fun `a bare read takes the receiver of the with, run or apply around it`() {
        // test input
        val accepted = """
            fun a(bars: PaddingValues) = with(bars) { Modifier.padding(calculateTopPadding() + DsSpace.stackXl) }
            fun b(bars: PaddingValues) = bars.run { Modifier.padding(calculateTopPadding()) }
            fun c(insets: WindowInsets) = insets.apply { Column { Modifier.padding(asPaddingValues()) } }
            fun d(bars: PaddingValues) = with(bars) { Modifier.padding(this.calculateTopPadding()) }
            fun PaddingValues.e(density: Density) = with(density) { Modifier.padding(calculateTopPadding()) }
        """
        val foreign = """
            class FakeBars { fun calculateTopPadding(): Dp = brandGap() }
            fun a(bars: FakeBars) = with(bars) { Modifier.padding(calculateTopPadding() + DsSpace.stackXl) }
            fun b(bars: FakeBars) = bars.run { Modifier.padding(this.calculateTopPadding()) }
        """
        val own = """
            fun a() = with(WindowInsets(top = 24)) { Modifier.padding(asPaddingValues()) }
            fun b(density: Density) = with(WindowInsets(top = 24)) { with(density) { Modifier.padding(asPaddingValues()) } }
            fun WindowInsets.c() = with(WindowInsets(top = 24)) { Modifier.padding(asPaddingValues()) }
            fun d() = Modifier.padding(calculateTopPadding())
        """

        assertEquals(emptyList(), flagged(accepted))
        assertEquals(listOf("calculateTopPadding()", "this.calculateTopPadding()"), flagged(foreign))
        assertEquals(listOf("asPaddingValues()", "asPaddingValues()", "asPaddingValues()", "calculateTopPadding()"), flagged(own))
    }

    @Test
    fun `an inset rooted at WindowInsets is a finding where no spacing goes`() {
        // test input: an elevation, a border's width and a shape
        val inset = "WindowInsets.systemBars.asPaddingValues().calculateTopPadding()"
        val code = """
            @Composable fun A() {
                Surface(shadowElevation = $inset) {}
                Box(Modifier.border($inset, DsColor.surface))
                Card(shape = RoundedCornerShape($inset)) {}
                Box(Modifier.padding($inset))
            }
        """

        assertEquals(listOf(inset, inset, inset), flagged(code))
    }

    @Test
    fun `what follows WindowInsets is judged too`() {
        // test input: a chain is no inset for its root alone
        val code = """
            fun a() = Modifier.padding(WindowInsets.systemBars.add(WindowInsets(top = 24)).asPaddingValues())
            fun b() = Modifier.padding(WindowInsets.systemBars.asPaddingValues().calculateTopPadding().coerceAtLeast(brandGap()))
        """

        assertEquals(
            listOf(
                "WindowInsets.systemBars.add(WindowInsets(top = 24)).asPaddingValues()",
                "brandGap()",
            ),
            flagged(code),
        )
    }

    @Test
    fun `a WindowInsets handed over as an object is no value this rule judges`() {
        // test input: Compose's modifiers and parameters that take a WindowInsets, and a zero one that switches insets off
        val code = """
            @Composable fun A(insets: WindowInsets) {
                Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing))
                Box(Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top)))
                Box(Modifier.consumeWindowInsets(WindowInsets.navigationBars).consumeWindowInsets(insets.asPaddingValues()))
                Spacer(Modifier.windowInsetsTopHeight(WindowInsets.statusBars).windowInsetsStartWidth(insets))
                Scaffold(contentWindowInsets = WindowInsets.systemBars) {}
                Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0)) {}
                TopAppBar(windowInsets = WindowInsets(0))
                val held = WindowInsets.systemBars
                Scaffold(contentWindowInsets = held) {}
            }
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `the nearest lambda that can have an it decides what it is`() {
        // test input: Scaffold's own `it` inside a let; remember and with have none, so the let's subject is read
        val code = """
            class ScreenState
            @Composable fun Screen(state: ScreenState?) {
                state?.let { Scaffold { Box(Modifier.padding(top = it.calculateTopPadding())) } }
            }
            fun a(bars: PaddingValues) = bars.let { remember { with(density) { Modifier.padding(it.calculateTopPadding()) } } }
            fun b() = WindowInsets(top = 24).let { remember { with(density) { Modifier.padding(it.asPaddingValues()) } } }
        """

        assertEquals(listOf("it.asPaddingValues()"), flagged(code))
    }

    @Test
    fun `a branch of statements is judged by its result and the locals that reads`() {
        // test input
        val code = """
            @Composable fun A(includeIme: Boolean) {
                val insets = if (includeIme) {
                    val keyboard = WindowInsets.ime
                    WindowInsets.safeDrawing.union(keyboard)
                } else WindowInsets.safeDrawing
                LazyColumn(contentPadding = insets.asPaddingValues()) {}
                val chosen = when {
                    includeIme -> { val own = WindowInsets(top = 24); WindowInsets.safeDrawing.union(own) }
                    else -> WindowInsets.safeDrawing
                }
                LazyRow(contentPadding = chosen.asPaddingValues()) {}
            }
        """

        assertEquals(listOf("chosen.asPaddingValues()"), flagged(code))
    }

    @Test
    fun `only an extension of the file that can take the receiver and the arguments shadows Compose's`() {
        // test input: a bridge from Android Views has the same name on another type
        val unrelated = """
            import androidx.compose.foundation.layout.asPaddingValues

            private fun androidx.core.graphics.Insets.asPaddingValues(): PaddingValues = PaddingValues()
            private fun WindowInsets.asPaddingValues(extra: Dp, side: Side): PaddingValues = brandPadding()
            private fun Float.toDp(): Dp = brandGap()
            fun a() = LazyColumn(contentPadding = WindowInsets.safeDrawing.asPaddingValues()) {}
            fun WindowInsets.b() = Modifier.padding(asPaddingValues())
            fun c(d: Density, insets: WindowInsets) = Modifier.padding(with(d) { insets.getTop(this).toDp() })
        """
        val shadows = listOf(
            "fun WindowInsets?.asPaddingValues(): PaddingValues = brandPadding()",
            "fun Any.asPaddingValues(): PaddingValues = brandPadding()",
            "fun <T> T.asPaddingValues(extra: Dp = brandGap()): PaddingValues = brandPadding()",
            "typealias Bars = WindowInsets; fun Bars.asPaddingValues(): PaddingValues = brandPadding()",
        )
        val sameType = """
            import com.example.ScreenInsets

            fun ScreenInsets.asPaddingValues(): PaddingValues = brandPadding()
            fun a(insets: ScreenInsets) = Modifier.padding(insets.asPaddingValues())
        """
        val pixels = """
            fun Int.toDp(): Dp = brandGap()
            fun a(d: Density, insets: WindowInsets) = Modifier.padding(with(d) { insets.getTop(this).toDp() })
        """

        assertEquals(emptyList(), flagged(unrelated))
        for (shadow in shadows) {
            val code = "$shadow\nfun a(insets: WindowInsets) = Modifier.padding(insets.asPaddingValues())"
            assertEquals(listOf("insets.asPaddingValues()"), flagged(code), shadow)
        }
        assertEquals(listOf("insets.asPaddingValues()"), flagged(sameType))
        assertEquals(listOf("with(d) { insets.getTop(this).toDp() }"), flagged(pixels))
    }

    @Test
    fun `accepts a clamp or a pick of two whose every operand is an inset or a token`() {
        // test input: Compose's functions on Dp (androidx.compose.ui.unit) and Kotlin's on any Comparable
        val code = """
            import androidx.compose.ui.unit.max as larger
            import kotlin.comparisons.minOf

            @Composable fun A(bars: PaddingValues, insets: WindowInsets, density: Density) {
                val ime = WindowInsets.ime.asPaddingValues().calculateBottomPadding()
                Box(Modifier.padding(bottom = WindowInsets.ime.asPaddingValues().calculateBottomPadding().coerceAtLeast(DsSpace.stackXl)))
                Box(Modifier.padding(bottom = DsSpace.stackXl.coerceAtMost(ime) + DsSpace.stackXl))
                Box(Modifier.padding(top = bars.calculateTopPadding().coerceIn(DsSpace.stackXl, ime)))
                Box(Modifier.padding(top = larger(bars.calculateTopPadding(), DsSpace.stackXl), bottom = min(ime, DsSpace.stackXl)))
                Box(Modifier.padding(top = maxOf(bars.calculateTopPadding(), DsSpace.stackXl, ime), bottom = minOf(ime, DsSpace.stackXl)))
                Box(Modifier.padding(top = with(density) { insets.getTop(this).toDp().coerceAtLeast(DsSpace.stackXl) }))
            }
        """

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `an operand of a clamp that is no inset and no token is the finding`() {
        // test input: DsRawValue has the `8.dp`; a number that is no Dp, or a function of another library or the file, is no clamp
        val code = """
            import kotlin.math.max

            fun Dp.coerceAtMost(limit: Dp): Dp = brandGap()
            fun a(bars: PaddingValues) = Modifier.padding(bars.calculateTopPadding().coerceAtLeast(brandGap()))
            fun b(bars: PaddingValues) = Modifier.padding(maxOf(bars.calculateTopPadding(), 8.dp))
            fun c(bars: PaddingValues) = Modifier.padding(bars.calculateTopPadding().coerceAtLeast(24))
            fun d(bars: PaddingValues) = Modifier.padding(max(bars.calculateTopPadding(), DsSpace.stackXl))
            fun e(bars: PaddingValues) = Modifier.padding(bars.calculateTopPadding().coerceAtMost(DsSpace.stackXl))
            fun f(bars: PaddingValues) = Modifier.padding(bars.calculateTopPadding().coerceIn(range))
            fun g(bars: PaddingValues) = Modifier.shadow(maxOf(bars.calculateTopPadding(), DsSpace.stackXl))
        """

        assertEquals(
            listOf(
                "brandGap()",
                "bars.calculateTopPadding().coerceAtLeast(24)",
                "max(bars.calculateTopPadding(), DsSpace.stackXl)",
                "bars.calculateTopPadding().coerceAtMost(DsSpace.stackXl)",
                "bars.calculateTopPadding().coerceIn(range)",
                "maxOf(bars.calculateTopPadding(), DsSpace.stackXl)",
            ),
            flagged(code),
        )
    }
}
