package agency.izzy.ds.detekt2

import dev.detekt.api.Config
import dev.detekt.api.Detektion
import dev.detekt.api.FileProcessListener
import dev.detekt.api.RuleSetProvider
import dev.detekt.test.TestConfig
import dev.detekt.test.lint
import dev.detekt.test.utils.compileContentForTest
import org.jetbrains.kotlin.psi.KtFile
import org.junit.jupiter.api.io.TempDir
import agency.izzy.ds.rules.Violation
import java.nio.file.Files
import java.nio.file.Path
import java.util.ServiceLoader
import java.util.zip.ZipFile
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class IzzyDsRulesV2Test {
    @TempDir
    lateinit var dir: Path

    private fun listing(): List<String> = Files.list(dir).use { s -> s.map { it.fileName.toString() }.toList() }

    private val ids = listOf("DsTokenUse", "DsRawValue", "DsHardcodedText", "DsUnparsableSource")

    @Test
    fun `the provider is found as a service and keys the four rules by name in order`() {
        val provider = ServiceLoader.load(RuleSetProvider::class.java).single { it.ruleSetId.value == "IzzyDs" }
        assertTrue(provider is IzzyDsRuleSetProvider)
        assertEquals(ids, provider.instance().rules.keys.map { it.value })
    }

    @Test
    fun `DsRawValue reports a raw dp with the izzy-ds message suffix`() {
        val findings = DsRawValue(Config.empty).lint("val g = 13.dp // test input")
        assertEquals(1, findings.size)
        assertTrue(findings.single().message.contains("[izzy-ds:symbol="), findings.single().message)
    }

    @Test
    fun `DsTokenUse accepts a registry symbol read from its config`() {
        val code = "fun A() { Modifier.padding(DsSpace.inlineMd) } // test input"
        assertEquals(emptyList(), DsTokenUse(TestConfig("registrySymbols" to listOf("DsSpace.inlineMd"))).lint(code))
        assertEquals(1, DsTokenUse(Config.empty).lint(code).size)
    }

    @Test
    fun `DsTokenUse takes a draw call's style = Stroke(…) for a draw style and still judges a text style (issue 163)`() {
        val rule = DsTokenUse(TestConfig("registrySymbols" to listOf("DsColor.textDefault")))
        // test input: the focus ring of issue 163, then the app's own Stroke and a text style that is no token
        val draw = """
            import androidx.compose.ui.graphics.drawscope.Stroke

            fun DrawScope.ring(stroke: Float) = drawRect(color = DsColor.textDefault, style = Stroke(stroke))
        """.trimIndent()
        val other = """
            import com.example.draw.Stroke

            fun DrawScope.ring(stroke: Float) = drawRect(color = DsColor.textDefault, style = Stroke(stroke))
            @Composable fun A(label: String) = Text(label, style = loadStyle())
        """.trimIndent()

        assertEquals(emptyList(), rule.lint(draw))
        val found = rule.lint(other).map { it.message }
        assertEquals(2, found.size, found.toString())
        assertTrue(found[0].contains("Cannot tell that 'Stroke(stroke)'"), found[0])
        assertTrue(found[1].contains("Cannot tell that 'loadStyle()'"), found[1])
    }

    @Test
    fun `the two rules share the bare pixel amounts of a stroke and of a WindowInsets (issue 165)`() {
        val tokens = DsTokenUse(TestConfig("registrySymbols" to listOf("DsBorder.width", "DsSpace.top", "DsColor.line")))
        // test input: the positions of issue 165, from tokens, the system and the drawing's size, then from raw amounts
        val imports = """
            import androidx.compose.foundation.layout.WindowInsets
            import androidx.compose.ui.graphics.drawscope.Stroke
        """.trimIndent()
        val accepted = imports + "\n" + """
            fun DrawScope.ring() = drawRect(DsColor.line, style = Stroke(width = DsBorder.width.toPx()))
            fun DrawScope.dial() = drawLine(DsColor.line, from, to, strokeWidth = size.minDimension / 12)
            fun DrawScope.hairline() = drawPoints(points, mode, DsColor.line, strokeWidth = Stroke.HairlineWidth)
            fun system() = Modifier.windowInsetsPadding(WindowInsets.systemBars)
            fun none() = Scaffold(contentWindowInsets = WindowInsets(0, 0, 0, 0)) {}
            fun top() = Modifier.windowInsetsPadding(WindowInsets(top = DsSpace.top))
        """.trimIndent()
        val reported = imports + "\n" + """
            fun DrawScope.ring() = drawRect(DsColor.line, style = Stroke(width = 2f))
            fun DrawScope.line() = drawLine(DsColor.line, from, to, strokeWidth = brandLine())
            fun top() = Modifier.windowInsetsPadding(WindowInsets(top = 24))
            fun brand() = Modifier.windowInsetsPadding(WindowInsets(top = brandGap()))
        """.trimIndent()

        assertEquals(emptyList(), tokens.lint(accepted).map { it.message })
        assertEquals(emptyList(), DsRawValue(Config.empty).lint(accepted).map { it.message })
        assertEquals(
            listOf(
                "Cannot tell that 'brandLine()' is a registry token for 'strokeWidth': the rule reads this file alone and does not see what it is. Write a token through toPx(), or Stroke.HairlineWidth; if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress(\"DsTokenUse\")",
                "Cannot tell that 'brandGap()' is a registry token for 'top': the rule reads this file alone and does not see what it is. Write <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload; if the value is right, say why: // izzy-ds: <reason> on the line above @Suppress(\"DsTokenUse\")",
            ),
            tokens.lint(reported).map { it.message.substringBefore(" [izzy-ds:") },
        )
        assertEquals(
            listOf(
                "Use a registry token through toPx(), or Stroke.HairlineWidth, instead of the raw stroke width '2f'",
                "Use a registry token instead of the raw inset '24' for 'top': <token>.roundToPx() in a Density scope for a side in pixels, or a Dp <token> for the Dp overload",
            ),
            DsRawValue(Config.empty).lint(reported).map { it.message.substringBefore(" [izzy-ds:") },
        )
    }

    @Test
    fun `DsRawValue reports unnamed points and a padded inset at the number, and suppressing it leaves no other finding (issue 165)`() {
        val tokens = DsTokenUse(TestConfig("registrySymbols" to listOf("DsColor.line")))
        // test input: a literal width of drawPoints, and the padding that was DsTokenUse's finding before
        val imports = """
            import androidx.compose.foundation.layout.WindowInsets
            import androidx.compose.foundation.layout.asPaddingValues
            import androidx.compose.ui.graphics.PointMode
        """.trimIndent()
        val dots = "fun DrawScope.dots(points: List<Offset>, mode: PointMode) = drawPoints(points, mode, DsColor.line, 3f)"
        val padded = "fun padded() = Modifier.padding(WindowInsets(top = 24).asPaddingValues())"
        val code = "$imports\n$dots\n$padded"
        val suppressed = "$imports\n@Suppress(\"DsRawValue\")\n$dots\n@Suppress(\"DsRawValue\")\n$padded"

        assertEquals(
            listOf("DsRawValue 4:${dots.indexOf("3f") + 1}", "DsRawValue 5:${padded.indexOf("24") + 1}"),
            DsRawValue(Config.empty).lint(code).map { "${DsRawValue(Config.empty).ruleName} ${it.entity.location.source.line}:${it.entity.location.source.column}" },
        )
        assertEquals(emptyList(), tokens.lint(code).map { it.message })
        assertEquals(emptyList(), DsRawValue(Config.empty).lint(suppressed).map { it.message })
        assertEquals(emptyList(), tokens.lint(suppressed).map { it.message })
    }

    @Test
    fun `DsTokenUse accepts a system inset beside a token and a shape built from tokens (issues 176 and 165)`() {
        val rule = DsTokenUse(TestConfig("registrySymbols" to listOf("DsSpace.stackXl", "DsRadius.control")))
        // test input: the padding of issue 176 and the shapes of issue 165, then an unknown value in each
        val accepted = """
            @Composable fun A(bars: PaddingValues) {
                LazyColumn(contentPadding = PaddingValues(top = bars.calculateTopPadding() + DsSpace.stackXl)) {}
                Box(Modifier.padding(WindowInsets.systemBars.asPaddingValues().calculateTopPadding() + DsSpace.stackXl))
                Card(shape = AbsoluteRoundedCornerShape(DsRadius.control)) {}
                Card(shape = GenericShape { size, _ -> lineTo(size.width, 0f) }) {}
            }
        """.trimIndent()
        val reported = """
            @Composable fun A(bars: PaddingValues) {
                LazyColumn(contentPadding = PaddingValues(top = bars.calculateTopPadding() + brandGap())) {}
                Card(shape = AbsoluteRoundedCornerShape(brandRadius())) {}
            }
        """.trimIndent()

        assertEquals(emptyList(), rule.lint(accepted))
        val found = rule.lint(reported).map { it.message }
        assertEquals(2, found.size, found.toString())
        assertTrue(found[0].contains("Cannot tell that 'brandGap()' is a registry token for 'top'"), found[0])
        assertTrue(found[1].contains("Cannot tell that 'brandRadius()' is a registry token for 'shape'"), found[1])
    }

    @Test
    fun `DsHardcodedText and DsUnparsableSource report through the wrapper`() {
        assertEquals(1, DsHardcodedText(Config.empty).lint("fun A() { Text(\"Hello\") } // test input").size)
        assertEquals(1, DsUnparsableSource(Config.empty).lint("fun a( { // test input", compile = false).size)
    }

    @Test
    fun `the analysed-files listener is found as a service`() {
        val listener = ServiceLoader.load(FileProcessListener::class.java).single { it is AnalysedFilesListener }
        assertEquals("IzzyDsAnalysedFiles", listener.id)
    }

    @Test
    fun `DsTokenUse refuses a symbol list that is not a list of strings, naming the key`() {
        for ((key, value) in listOf("registrySymbols" to "DsSpace.inlineMd", "aliasSymbols" to "MaterialTheme.colorScheme.primary", "registrySymbols" to listOf(1))) {
            val e = kotlin.test.assertFails("$key = $value") { DsTokenUse(TestConfig(key to value)).lint("val a = 1 // test input") }
            assertTrue(generateSequence(e) { it.cause }.any { it.message?.contains("IzzyDs.DsTokenUse.$key") == true }, e.toString())
        }
    }

    /** A listener writing to `dir/<name>`, started on [files]. */
    private fun started(files: List<KtFile>, name: String = "x.json"): Pair<AnalysedFilesListener, Path> {
        val out = dir.resolve(name)
        val listener = AnalysedFilesListener()
        listener.configure(TestConfig("IzzyDs" to mapOf("analysedFilesReport" to out.toString())))
        listener.onStart(files)
        return listener to out
    }

    @Test
    fun `the listener writes only the files every kit rule finished, and the rules that loaded, to the path in its config`() {
        val all = compileContentForTest("val a = 1 // test input", "All.kt")
        val some = compileContentForTest("val b = 2 // test input", "Some.kt")
        val built = compileContentForTest("val c = 3 // test input", "Built.kt")
        val unfinished = compileContentForTest("val d = 4 // test input", "Unfinished.kt")
        IzzyDsRuleSetProvider().instance().rules.values.forEach { it(Config.empty) } // detekt's descriptors, before onStart
        val (listener, out) = started(listOf(all, some, built, unfinished), "v2-0000.files.json")
        val rules = { IzzyDsRuleSetProvider().instance().rules.values.map { it(Config.empty) } }
        listener.onProcess(all)
        rules().forEach { it.lint(all) }
        listener.onProcessComplete(all, emptyList())
        listener.onProcess(some)
        DsRawValue(Config.empty).lint(some)
        listener.onProcessComplete(some, emptyList())
        listener.onProcess(built) // built for the file, as 2.0.0-alpha.6 does before its file-level suppression check, never visited
        rules()
        listener.onProcessComplete(built, emptyList())
        listener.onProcess(unfinished) // every rule ran, but detekt never reached onProcessComplete
        rules().forEach { it.lint(unfinished) }
        listener.onFinish(listOf(all, some, built, unfinished), Detektion(emptyList(), emptyList()))
        val text = Files.readString(out)
        assertTrue(text.startsWith("{\"version\":1,\"engine\":\"detekt-v2\",\"rules\":[\"DsTokenUse\",\"DsRawValue\",\"DsHardcodedText\",\"DsUnparsableSource\"],\"files\":["), text)
        assertTrue(text.contains("All.kt\""), text)
        assertTrue(!text.contains("Some.kt") && !text.contains("Built.kt") && !text.contains("Unfinished.kt"), text)
        assertEquals(listOf("v2-0000.files.json"), listing())
    }

    @Test
    fun `with no kit rule built in the run, the list names no rule and no file`() {
        val file = compileContentForTest("val a = 1 // test input", "NoRules.kt")
        IzzyDsRuleSetProvider().instance().rules.values.forEach { it(Config.empty) } // before onStart: does not count
        val (listener, out) = started(listOf(file))
        listener.onProcess(file)
        listener.onProcessComplete(file, emptyList())
        listener.onFinish(listOf(file), Detektion(emptyList(), emptyList()))
        assertEquals("{\"version\":1,\"engine\":\"detekt-v2\",\"rules\":[],\"files\":[]}\n", Files.readString(out))
    }

    @Test
    fun `a rule marks a file only once its visit returned`() {
        val file = compileContentForTest("val a = 1 // test input", "Throws.kt")
        val (listener, out) = started(listOf(file))
        listener.onProcess(file)
        // all four built for the file (DsRawValue too), three visit it, and DsRawValue's id comes from a visit that throws
        IzzyDsRuleSetProvider().instance().rules.values.map { it(Config.empty) }.filter { it !is DsRawValue }.forEach { it.lint(file) }
        kotlin.test.assertFails { ThrowingRawValue().lint(file) }
        listener.onProcessComplete(file, emptyList())
        listener.onFinish(listOf(file), Detektion(emptyList(), emptyList()))
        assertTrue(Files.readString(out).endsWith("\"files\":[]}\n"))
    }

    @Test
    fun `a config without the list path fails the listener's configuration`() {
        val e = kotlin.test.assertFailsWith<IllegalStateException> { AnalysedFilesListener().configure(Config.empty) }
        assertEquals(agency.izzy.ds.rules.NO_TARGET, e.message)
    }

    @Test
    fun `the JAR holds only the kit's classes, its services and its config`() {
        val jar = Path.of(System.getProperty("izzyds.jar"))
        val names = ZipFile(jar.toFile()).use { zip -> zip.entries().toList().map { it.name } }
        val foreign = names.filter { n -> listOf("kotlin/", "io/gitlab/", "io/github/", "org/jetbrains/", "com/intellij/", "dev/detekt/").any(n::startsWith) }
        assertEquals(emptyList(), foreign)
        assertTrue("META-INF/services/dev.detekt.api.RuleSetProvider" in names)
        assertTrue("META-INF/services/dev.detekt.api.FileProcessListener" in names)
        assertTrue("config/config.yml" in names)
        assertTrue(names.all { n -> n in setOf("agency/", "agency/izzy/") || n.startsWith("agency/izzy/ds/") || n.startsWith("META-INF/") || n == "config/" || n == "config/config.yml" }, names.toString())
    }
}

/** Test input: a rule whose analyzer throws on every file, registered under DsRawValue's id. */
private class ThrowingRawValue : IzzyDsRule(Config.empty, "test input", "DsRawValue") {
    override fun analyze(file: KtFile): List<Violation> = error("test input: the analyzer throws")
}
