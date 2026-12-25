package agency.izzy.ds.rules

import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import org.junit.jupiter.api.function.ThrowingSupplier
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals

class TokenUseAnalyzerTest {
    // Bare names, as Task 8 writes them (test input).
    private val settings = TokenSettings(
        registrySymbols = setOf(
            "DsColor.textDefault", "DsSpace.inlineMd", "DsRadius.control", "DsTypography.bodyMd", "DsColor.is",
        ),
        aliasSymbols = setOf("MaterialTheme.colorScheme.primary"),
    )

    /** What the rule flags in [code], which must parse: a file with a syntax error would pass every `[]` test. */
    private fun flagged(code: String, with: TokenSettings = settings): List<String> {
        val file = parse(code)
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        return TokenUseAnalyzer.analyze(file, with).map { it.element.text }
    }

    @Test
    fun `allows`() {
        // test input
        val code = """
            @Composable fun A() { Box(Modifier.padding(DsSpace.inlineMd)); Box(Modifier.padding(horizontal = DsSpace.inlineMd)) }
            fun B() { val gap = DsSpace.inlineMd; Box(Modifier.padding(gap)) }
            @Composable fun X(gap: Dp) { Box(Modifier.padding(gap)) }
            fun C(t: String) { Text(t, color = MaterialTheme.colorScheme.primary) }
            @Composable fun D() { Box(Modifier.background(DsColor.`is`)) }
            @Composable fun E(c: Boolean) { Box(Modifier.padding(if (c) DsSpace.inlineMd else 0.dp)) }
            fun F(t: String) { val c by animateColorAsState(DsColor.textDefault); Text(t, color = c) }
            @Composable fun G() { Button(onClick = {}, shape = RoundedCornerShape(DsRadius.control)) {} }
            fun H() { Box(Modifier.clip(RoundedCornerShape(DsRadius.control))); LazyColumn(contentPadding = PaddingValues(DsSpace.inlineMd)) {} }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `flags`() {
        // test input
        val code = """
            @Composable fun A() { Box(Modifier.padding(DsSpace.unknownGap)) }
            fun B(t: String) { Text(t, color = MaterialTheme.colorScheme.tertiary) }
            @Composable fun C() { Box(Modifier.background(brandColor())) }
            fun D() { val g = other.gap; Box(Modifier.padding(g)) }
            @Composable fun E() { Box(Modifier.clip(RoundedCornerShape(DsRadius.unknown))) }
        """.trimIndent()

        assertEquals(
            listOf("DsSpace.unknownGap", "MaterialTheme.colorScheme.tertiary", "brandColor()", "g", "DsRadius.unknown"),
            flagged(code),
        )
    }

    @Test
    fun `does not double-report raw literals`() {
        // test input: every one is DsRawValue's (flagged or neutral), so this rule leaves it alone
        val code = """
            @Composable fun A(c: Boolean) {
                Box(Modifier.padding(13.dp).size(g.dp).background(Color(0xFF0A0B10)).border(1.dp, Color.Red))
                Text("x", fontSize = 14.sp, fontWeight = FontWeight.Bold, fontFamily = FontFamily.Monospace)
                Text("x", style = TextStyle(fontSize = 3.sp), color = Color.hsv(1f, 1f, 1f))
                Box(Modifier.padding(0.dp).clip(RoundedCornerShape(50)).shadow(Dp(4f)))
            }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `gives no finding on idiomatic Compose`() {
        // test input: ordinary screens that reach every value through a token, an alias, the theme or the caller
        val code = """
            import androidx.compose.foundation.layout.PaddingValues
            import androidx.compose.ui.Modifier

            @Composable
            fun Screen(modifier: Modifier = Modifier, state: UiState, colors: CardColors, onClick: () -> Unit) {
                Scaffold { innerPadding ->
                    LazyColumn(modifier = modifier.padding(innerPadding), contentPadding = innerPadding) {
                        items(state.rows) { Row(Modifier.padding(it.gap)) }
                    }
                }
                Surface(color = colors.containerColor, contentColor = LocalContentColor.current) {}
                Text(state.title, style = MaterialTheme.typography.bodyLarge, color = Color.Unspecified)
                Text(state.title, style = DsTypography.bodyMd.copy(color = DsColor.textDefault, textAlign = TextAlign.Center))
                Text(state.title, fontSize = DsTypography.bodyMd.fontSize, style = LocalTextStyle.current)
                Text(state.title, style = TextStyle.Default)
                Box(
                    modifier
                        .fillMaxWidth()
                        .padding(start = DsSpace.inlineMd, end = -DsSpace.inlineMd)
                        .offset { IntOffset(state.x, 0) }
                        .shadow(elevation = Dp.Hairline, shape = CircleShape, clip = false)
                        .height(IntrinsicSize.Min)
                        .background(Brush.verticalGradient(listOf(DsColor.textDefault, Color.Transparent)))
                        .background(brush = Brush.linearGradient(0f to DsColor.textDefault, 1f to Color.Transparent))
                        .border(BorderStroke(Dp.Hairline, SolidColor(DsColor.textDefault)))
                        .padding(WindowInsets.systemBars.asPaddingValues())
                        .clip(RectangleShape)
                )
                Button(
                    onClick = onClick,
                    colors = ButtonDefaults.buttonColors(containerColor = DsColor.textDefault),
                    elevation = ButtonDefaults.buttonElevation(),
                    contentPadding = ButtonDefaults.ContentPadding,
                    shape = ButtonDefaults.shape,
                ) {}
                HorizontalDivider(thickness = DividerDefaults.Thickness, color = state.divider ?: DsColor.textDefault)
                val tint = when (state.level) {
                    0 -> DsColor.textDefault
                    else -> { MaterialTheme.colorScheme.primary }
                }
                Icon(Icons.Default.Close, null, Modifier.background(tint.copy(alpha = 0.5f)))
                Row(horizontalArrangement = Arrangement.spacedBy(DsSpace.inlineMd + DsSpace.inlineMd)) {}
                Column(verticalArrangement = Arrangement.Absolute.spacedBy(DsSpace.inlineMd)) {}
            }

            class Card(private val gap: Dp) {
                @Composable fun Content() = Box(Modifier.padding(this.gap))
            }
        """.trimIndent()

        assertEquals(
            emptyList(),
            flagged(code, settings.copy(aliasSymbols = settings.aliasSymbols + "MaterialTheme.typography.bodyLarge")),
        )
    }

    @Test
    fun `counts a token reached through a member import, an import alias or its full name`() {
        // test input
        val code = """
            import agency.izzy.ds.tokens.DsSpace.inlineMd
            import agency.izzy.ds.tokens.DsRadius.control as corner
            import agency.izzy.ds.tokens.DsColor as C
            import androidx.compose.material3.MaterialTheme as M3

            @Composable fun A() {
                Box(Modifier.padding(inlineMd).clip(RoundedCornerShape(corner)).background(C.textDefault))
                Text("x", color = M3.colorScheme.primary)
                Box(Modifier.padding(agency.izzy.ds.tokens.DsSpace.inlineMd))
                Text("x", color = C.unknown)
            }
        """.trimIndent()

        assertEquals(listOf("C.unknown"), flagged(code))
    }

    @Test
    fun `judges only Compose's Modifier and value calls`() {
        // test input
        val code = """
            import com.example.layout.Modifier

            @Composable fun A(other: Painter) {
                other.padding(brandGap())
                Box(Modifier.padding(brandGap()))
                val s = com.example.shapes.RoundedCornerShape(brandGap())
                val t = androidx.compose.foundation.shape.RoundedCornerShape(brandRadius())
                Box(androidx.compose.ui.Modifier.padding(brandInset()))
            }
        """.trimIndent()

        assertEquals(listOf("brandRadius()", "brandInset()"), flagged(code))
    }

    @Test
    fun `reports what is written, through parentheses and signs`() {
        // test input
        val code = """
            @Composable fun A() { Box(Modifier.padding((other.gap)).offset(x = -(other.x))) }
            fun B() { Text("x", color = (DsColor.textDefault)) }
        """.trimIndent()

        assertEquals(listOf("(other.gap)", "-(other.x)"), flagged(code))
    }

    @Test
    fun `reads names from the PSI, not the text`() {
        // test input
        val code = """
            @Composable fun A() { Box(Modifier.padding(DsSpace . /* gap */ inlineMd).background(DsColor
                .textDefault)) }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `reports each violation with its rule, message and enclosing symbol`() {
        // test input
        val code = """
            @Composable fun A() { Box(Modifier.padding(DsSpace.unknownGap)) }
            fun B(t: String) { Text(t, color = brandColor()) }
        """.trimIndent()

        assertEquals(
            listOf(
                Triple(RuleIds.TOKEN_USE, "A()", "Use a registry token for 'padding' (found 'DsSpace.unknownGap')"),
                Triple(RuleIds.TOKEN_USE, "B(String)", "Cannot tell that 'brandColor()' is a registry token for 'color': the rule reads this file alone and does not see what it is. Write the token here; if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress(\"DsTokenUse\")"),
            ),
            TokenUseAnalyzer.analyze(parse(code), settings).map { Triple(it.ruleId, it.symbol, it.message) },
        )
    }

    @Test
    fun `gives overloads different identities and keeps them when a function is added above`() {
        // test input
        val before = """
            @Composable fun pad(gap: Int) = Box(Modifier.padding(brandGap()))
            fun pad(gap: String) = Box(Modifier.padding(brandGap()))
        """.trimIndent()
        val after = "fun unrelated() = Unit\n$before"

        val identities = { code: String -> TokenUseAnalyzer.analyze(parse(code), settings).map { it.symbol to it.snippet } }

        assertEquals(listOf("pad(Int)" to "brandGap()", "pad(String)" to "brandGap()"), identities(before))
        assertEquals(identities(before), identities(after))
    }

    @Test
    fun `leaves a file this parser cannot read to the engine that runs it again`() {
        // test input: one broken function between two that the parser recovers
        val code = """
            @Composable fun ok() = Box(Modifier.padding(brandGap()))
            fun broken() { val x = }
            @Composable fun later() = Text("x", color = brandColor())
        """.trimIndent()
        val file = parse(code)

        assertEquals(listOf(RuleIds.UNPARSABLE), ParseHealthAnalyzer.analyze(file).map { it.ruleId })
        assertEquals(emptyList(), TokenUseAnalyzer.analyze(file, settings))
    }

    @Test
    fun `returns one finding for a selector chain of 2000 links`() {
        // test input: a long argument and a long modifier chain
        val argument = "@Composable fun a() = Box(Modifier.padding(root" + ".child".repeat(2000) + "))"
        val chain = "@Composable fun b() = Box(Modifier" + ".padding(DsSpace.inlineMd)".repeat(2000) + ".padding(other.gap))"

        val found = assertTimeoutPreemptively(Duration.ofSeconds(30), ThrowingSupplier { flagged("$argument\n$chain") })

        assertEquals(listOf("root" + ".child".repeat(2000), "other.gap"), found)
    }

    @Test
    fun `resolves long alias chains declared in two functions once`() {
        // test input: every name is declared twice, so resolving it again at each level would be exponential
        // Locals are declared in order, as Kotlin requires. A class's getters may name properties declared after them,
        // so the class lists the bad chain backwards, the worst order for a resolver that walks the file in order.
        val good = (1..200).joinToString("\n") { "    val a$it = a${it - 1}" }
        val bad = (1..200).map { "    val b$it = b${it - 1}" }
        val badGetters = (1..200).reversed().joinToString("\n") { "    val b$it get() = b${it - 1}" }
        val head = "    val a0 = DsSpace.inlineMd\n$good\n    val b0 = other.gap\n"
        val use = "Box(Modifier.padding(a200).offset(b200))"
        val code = "@Composable fun f() {\n$head${bad.joinToString("\n")}\n    $use\n}\n" +
            "class G {\n$head$badGetters\n    @Composable fun g() = $use\n}\n"

        val found = assertTimeoutPreemptively(Duration.ofSeconds(30), ThrowingSupplier { flagged(code) })

        assertEquals(listOf("b200", "b200"), found)
    }

    @Test
    fun `leaves a cycle of aliases unresolved`() {
        // test input: names that only name each other are no token, whichever is asked first
        val code = """
            class Cycle {
                val a: Dp get() = if (on) b else DsSpace.inlineMd
                val b: Dp get() = a
                @Composable fun f() = Box(Modifier.padding(a).padding(b))
            }
        """.trimIndent()

        assertEquals(listOf("a", "b"), flagged(code))
    }

    @Test
    fun `judges gradient colours and the Color parameters of Defaults Colors calls`() {
        // test input
        val code = """
            @Composable fun A() {
                Box(Modifier.background(Brush.verticalGradient(listOf(DsColor.textDefault, brandColor()), tileMode = TileMode.Clamp)))
                Box(Modifier.background(Brush.linearGradient(0f to brandStart(), 1f to DsColor.textDefault, start = Offset.Zero)))
                Box(Modifier.border(BorderStroke(Dp.Hairline, SolidColor(brandEdge()))))
                Button(onClick = {}, colors = ButtonDefaults.buttonColors(disabledContentColor = brandMuted())) {}
                Box(Modifier.background(brush = Brush.sweepGradient(colors = brandColors())))
            }
        """.trimIndent()

        assertEquals(listOf("brandColor()", "brandStart()", "brandEdge()", "brandMuted()", "brandColors()"), flagged(code))
    }

    @Test
    fun `flags a var, a non-token beside a parameter of its name, an animated non-token and a remembered non-token`() {
        // test input: `remember { … }` is read through to its result, so a remembered non-token is flagged
        val code = """
            @Composable fun A() { var gap = DsSpace.inlineMd; Box(Modifier.padding(gap)) }
            fun B(pad: Dp) { Box(Modifier.padding(pad)) }
            @Composable fun C() { val pad = brandGap(); Box(Modifier.padding(pad)) }
            fun D() { val c by animateColorAsState(brandColor()); Text("x", color = c) }
            @Composable fun E() { val inset = remember { brandInset() }; Box(Modifier.padding(inset)) }
        """.trimIndent()

        assertEquals(listOf("gap", "pad", "c", "inset"), flagged(code))
    }
}
