package agency.izzy.ds.rules

import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively
import org.junit.jupiter.api.function.ThrowingSupplier
import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals

class HardcodedTextAnalyzerTest {
    /** What the rule flags in [code], which must parse: a file with a syntax error would pass every `[]` test. */
    private fun flagged(code: String): List<String> {
        val file = parse(code)
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        return HardcodedTextAnalyzer.analyze(file).map { it.element.text }
    }

    @Test
    fun `flags`() {
        // test input
        // `showSnackbar` suspends, so it is called from a suspend function of its own.
        val code = "@Composable fun A(ctx: Context, name: String, i: ImageVector) {\n" + """
            Toast.makeText(ctx, "Saved", Toast.LENGTH_SHORT)
            Text("Hello")
            Text(text = "Hello ${'$'}name")
            Icon(i, contentDescription = "Close")
            Box(Modifier.semantics { contentDescription = "Card" })
            Box(Modifier.clickable(onClickLabel = "Open") {})
            BasicText("Hi")
            val s = AnnotatedString("Hi")
            Text(${"\"\"\""}raw${"\"\"\""})
        """.trimIndent() + "\n}\nsuspend fun B(host: SnackbarHostState) = host.showSnackbar(\"Saved\")\n"

        assertEquals(
            listOf(
                "\"Saved\"", "\"Hello\"", "\"Hello \$name\"", "\"Close\"", "\"Card\"", "\"Open\"", "\"Hi\"", "\"Hi\"",
                "\"\"\"raw\"\"\"", "\"Saved\"",
            ),
            flagged(code),
        )
    }

    @Test
    fun `allows`() {
        // test input
        val code = """
            @Composable fun A(name: String, count: Int, a: Int, b: Int, n: Int) {
                Text(stringResource(R.string.x)); Text(pluralStringResource(R.plurals.x, n, n))
                Text(name); Text("${'$'}count"); Text("${'$'}{a} / ${'$'}{b}")
                Text("—"); Text("42"); Text("")
                Box(Modifier.testTag("ds.button")); Log.d("Tag", "msg")
            }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `gives no finding on idiomatic Compose`() {
        // test input: ordinary screens, previews and plumbing that show no literal text to the user
        val code = """
            @Composable
            fun Screen(state: UiState, nav: NavController, host: SnackbarHostState, price: Double, items: List<Row>) {
                Text(text = state.title)
                Text(text = if (state.on) stringResource(R.string.on) else state.name)
                Text(state.subtitle ?: "")
                Text("%.1f".format(price))
                Text("${'$'}{state.done}/${'$'}{state.total} · ${'$'}{state.percent}% → ✓")
                Icon(Icons.Default.Close, contentDescription = null)
                Icon(Icons.Default.Info, contentDescription = stringResource(R.string.info))
                TopAppBar(title = { Text(stringResource(R.string.title)) })
                OutlinedTextField(state.query, {}, label = { Text(stringResource(R.string.search)) })
                Box(Modifier.testTag("screen.list").semantics { testTag = "list" })
                LazyColumn { items(items, key = { it.id }, contentType = { "row" }) { Text(it.label) } }
                key("header") { Text(state.header) }
                val saved = rememberSaveable(key = "query") { mutableStateOf("") }
                NavHost(nav, startDestination = "home") { composable("home") {}; composable(route = "details/{id}") {} }
                LaunchedEffect(Unit) { nav.navigate("details/${'$'}{state.id}"); Log.i("Screen", "opened ${'$'}{state.id}") }
                val text = buildString { append("plain"); append(state.title) }
                val sb = StringBuilder().append("plain")
                val styled = buildAnnotatedString { withStyle(SpanStyle()) { append(state.title) } }
                require(items.isNotEmpty()) { "items must not be empty" }
                check(state.ok) { error("bad state") }
                if (state.broken) throw IllegalStateException("broken")
                Text(text = "", modifier = Modifier.semantics { contentDescription = state.description })
            }

            @Preview(name = "Dark", uiMode = UI_MODE_NIGHT_YES)
            @Composable
            private fun ScreenPreview() { Text("Sample title"); Button(onClick = {}) { Text("Preview") } }

            @PreviewLightDark
            @Composable
            fun CardPreviews() = Card { Text(text = "Sample") }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `leaves the debug labels of Compose animations alone`() {
        // test input: animation-inspector labels that lint asks for; none is shown to the user
        val code = """
            import androidx.compose.animation.core.animateFloatAsState as fade

            @Composable
            fun Card(x: Float, s: Int, visible: Boolean) {
                val a by animateFloatAsState(x, label = "alpha")
                val d by animateDpAsState(DsSpace.inlineMd, label = "inset")
                val c by animateColorAsState(DsColor.textDefault, label = "tint")
                val f by fade(x, label = "fade alpha")
                val transition = updateTransition(s, label = "card")
                val scale by transition.animateFloat(label = "scale") { 1f }
                val infinite = rememberInfiniteTransition(label = "pulse")
                val pulse by infinite.animateFloat(0f, 1f, infiniteRepeatable(tween(DsMotion.slow)), label = "pulse alpha")
                val q by androidx.compose.animation.core.animateFloatAsState(x, label = "qualified")
                AnimatedContent(targetState = s, label = "content") { Text(stringResource(R.string.x)) }
                Crossfade(targetState = s, label = "fade") {}
                AnimatedVisibility(visible, label = "details") {}
            }
        """.trimIndent()

        assertEquals(emptyList(), flagged(code))
    }

    @Test
    fun `still flags a label on an animation name that is not Compose's`() {
        // test input: a foreign function of that name, and a user composable whose label is shown
        val code = """
            import com.example.charts.Crossfade

            @Composable fun A(s: Int) {
                Crossfade(targetState = s, label = "Revenue")
                com.example.anim.animateFloatAsState(1f, label = "Speed")
                Chip(label = "Filter")
            }
        """.trimIndent()

        assertEquals(listOf("\"Revenue\"", "\"Speed\"", "\"Filter\""), flagged(code))
    }

    @Test
    fun `flags literal text that reaches a sink through parentheses, branches or concatenation`() {
        // test input
        val code = """
            @Composable fun A(on: Boolean, name: String?, n: Int) {
                Text(("Hello"))
                Text(if (on) "On" else stringResource(R.string.off))
                Text(when { on -> { "Yes" } else -> "—" })
                Text(name ?: "Unknown")
                Text("Total: " + n)
                Text("\u00e9")
            }
        """.trimIndent()

        assertEquals(listOf("(\"Hello\")", "\"On\"", "\"Yes\"", "\"Unknown\"", "\"Total: \"", "\"\\u00e9\""), flagged(code))
    }

    @Test
    fun `flags the other sinks`() {
        // test input
        val code = """
            suspend fun A(host: SnackbarHostState, ctx: Context) {
                host.showSnackbar(message = "Saved", actionLabel = "Undo")
                host.showSnackbar("Deleted", "Restore")
                android.widget.Toast.makeText(ctx, "Copied", android.widget.Toast.LENGTH_SHORT)
            }

            @Composable
            fun B(q: String, onQuery: (String) -> Unit) {
                val t = buildAnnotatedString { withStyle(SpanStyle()) { append("Bold") }; this.append("Tail") }
                Box(Modifier.clearAndSetSemantics { this.stateDescription = "On"; paneTitle = "Menu" })
                OutlinedTextField(q, onQuery, placeholder = { Text("Search") })
                SearchField(placeholder = "Find")
                SettingsRow(title = "Settings", label = "Label")
                Box(Modifier.semantics { customActions = listOf(CustomAccessibilityAction("Archive") { true }) })
            }

            @Composable fun SearchField(placeholder: String) {}
            @Composable fun SettingsRow(title: String, label: String) {}
        """.trimIndent()

        assertEquals(
            listOf(
                "\"Saved\"", "\"Undo\"", "\"Deleted\"", "\"Restore\"", "\"Copied\"", "\"Bold\"", "\"Tail\"", "\"On\"",
                "\"Menu\"", "\"Search\"", "\"Find\"", "\"Settings\"", "\"Label\"", "\"Archive\"",
            ),
            flagged(code),
        )
    }

    @Test
    fun `judges only the sinks it names`() {
        // test input
        val code = """
            import com.example.pdf.Text

            @Composable fun A(ctx: Context, other: Factory) {
                Text("Heading")
                androidx.compose.material3.Text("Hello")
                com.example.ui.BasicText("Hi")
                other.makeText(ctx, "Saved", 0)
                StringBuilder().append("Body")
                val label = "Name"
            }
        """.trimIndent()

        assertEquals(listOf("\"Hello\""), flagged(code))
    }

    @Test
    fun `reports each violation with its rule, message and enclosing symbol`() {
        // test input
        val code = """
            @Composable fun A() { Text("Hello") }
            fun B(t: Int) { Icon(i, contentDescription = "Close   menu") }
        """.trimIndent()

        assertEquals(
            listOf(
                Triple(RuleIds.HARDCODED_TEXT, "A()", "Use a string resource instead of the hard-coded text '\"Hello\"'"),
                Triple(RuleIds.HARDCODED_TEXT, "B(Int)", "Use a string resource instead of the hard-coded text '\"Close menu\"'"),
            ),
            HardcodedTextAnalyzer.analyze(parse(code)).map { Triple(it.ruleId, it.symbol, it.message) },
        )
    }

    @Test
    fun `gives overloads different identities and keeps them when a function is added above`() {
        // test input
        val before = """
            @Composable fun label(n: Int) = Text("Items")
            fun label(n: String) = Text("Items")
        """.trimIndent()
        val after = "fun unrelated() = Unit\n$before"

        val identities = { code: String -> HardcodedTextAnalyzer.analyze(parse(code)).map { it.symbol to it.snippet } }

        assertEquals(listOf("label(Int)" to "\"Items\"", "label(String)" to "\"Items\""), identities(before))
        assertEquals(identities(before), identities(after))
    }

    @Test
    fun `leaves a file this parser cannot read to the engine that runs it again`() {
        // test input: one broken function between two that the parser recovers
        val code = """
            @Composable fun ok() = Text("Hello")
            fun broken() { val x = }
            @Composable fun later() = Text("World")
        """.trimIndent()
        val file = parse(code)

        assertEquals(listOf(RuleIds.UNPARSABLE), ParseHealthAnalyzer.analyze(file).map { it.ruleId })
        assertEquals(emptyList(), HardcodedTextAnalyzer.analyze(file))
    }

    @Test
    fun `walks a selector chain of 2000 links`() {
        // test input: a long chain without text, and a sink at the end of another
        val plain = "val x = root" + ".child".repeat(2000)
        val sink = "suspend fun f() = host" + ".child".repeat(2000) + ".showSnackbar(\"Saved\")"
        val semantics = "val m = Modifier" + ".semantics { contentDescription = \"Card\" }".repeat(2000)

        val found = assertTimeoutPreemptively(
            Duration.ofSeconds(30),
            ThrowingSupplier { flagged("$plain\n$sink\n$semantics") },
        )

        assertEquals(listOf("\"Saved\"") + List(2000) { "\"Card\"" }, found)
    }
}
