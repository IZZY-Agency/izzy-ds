package agency.izzy.ds.kit

import com.github.takahirom.roborazzi.CaptureResult
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.RoborazziOptions
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * The kit's own code against the result format izzy-ds reads (`src/adapters/android/render-results.ts`, Plan 6 Task 22).
 * It runs in every JVM run of an app, so it asserts nothing about one app's matrix: only what holds for any.
 */
class IzzyDsKitSelfTest {
    @get:Rule
    val temp = TemporaryFolder()

    private val shot = RenderUnitResult(
        run = "1765200000000-a1b2", engine = "jvm", component = "Button", state = "disabled", matrixKey = "izzy.dark.rtl.largest.ar-XB",
        screenshot = ScreenshotRecord(
            path = "screenshots/2dd75bcc82680353.png",
            roborazzi = RoborazziVerdict("changed", 0.42, "/r/app/src/test/screenshots/a.png", "/r/app/build/a_actual.png", "/r/app/build/a_compare.png"),
        ),
        a11y = listOf(
            AtfResult("TouchTargetSizeCheck", "ERROR", 3, "class:android.view.View#5", false, true, FullSize(101, 48, cut = true), "This item's size is 30dp x 30dp. \"Consider\"\n\u0007", ElementName("ds.open \"1\"", 2), elementPlace = 2, elementWindow = 2, elementId = 5, elementKind = ElementKind.NAME),
            AtfResult("TextContrastCheck", "WARNING", 11, "class:android.widget.TextView#7", true, false, null, "test input", elementText = "Pay \"now\"", elementTextCount = 2, elementTextDigest = "sha256:0", elementUnplaced = Unplaced.VIRTUAL, elementId = 7, elementKind = ElementKind.CLASS),
            AtfResult("ClickableSpanCheck", "NOT_RUN", 6, "none", false, false, null, "test input"),
        ),
        a11yCompleted = true, a11yChecksRun = 13,
        textContrast = TextContrast(
            texts = listOf(MeasuredText("Pay \"now\"", "Button at 44,120 (264x132 px)", 1, false, 14.0, true, true, "#777777", "#ffffff", 4.478089453577214, TextName("pay \"now\"", 1, 2), 7.25)),
            notVerified = listOf(UnmeasuredText("\uD83C\uDF89", "none", 2, NotMeasured.EMOJI.id, "test input")),
            strayPixels = 3, elements = listOf(ElementText("Pay \"now\"", 2, 1, "sha256:0")), behindDim = 4, problem = "test input",
        ),
        pseudoApplied = true, error = null,
    ) // test input

    @Test
    fun aWrittenResultReadsBackFieldForField() {
        val dir = temp.newFolder("run")
        val failed = shot.copy(state = "default", screenshot = null, a11y = null, a11yCompleted = null, a11yChecksRun = null, textContrast = null, pseudoApplied = null, error = "java.lang.IllegalStateException: test input")
        for (r in listOf(shot, failed)) {
            writeResult(dir, r)
            val file = File(dir, resultFileName(r.component, r.state, r.matrixKey))
            assertTrue("the result is at results/<h>.json", file.isFile)
            val json = parseJson(file.readText()) as Map<*, *>
            assertEquals(1L, json["version"])
            assertEquals(r, resultFrom(json))
        }
        val names = File(dir, "results").list()!!.sorted()
        assertEquals("only the two results, no temporary file left", 2, names.size)
        assertTrue(names.all { it.endsWith(".json") })
    }

    @Test
    fun theFileNameIsTheFormatsHash() {
        // test/fixtures/android/rendered/example/README.md: the example result's name
        assertEquals("results/2dd75bcc82680353.json", resultFileName("Button", "disabled", "izzy.dark.rtl.largest.ar-XB"))
    }

    @Test
    fun thePlanAndTheGalleryAreTheFormatsShape() {
        val plan = parseJson(plannedJson("r1", "jvm", listOf(Triple("Button", "default", "izzy.light.ltr.default.en")))) as Map<*, *>
        assertEquals(mapOf("version" to 1L, "run" to "r1", "engine" to "jvm", "planned" to listOf(mapOf("component" to "Button", "state" to "default", "matrixKey" to "izzy.light.ltr.default.en"))), plan)
        val gallery = parseJson(galleryJson("r1", emptyList())) as Map<*, *>
        assertEquals(mapOf("version" to 1L, "run" to "r1", "entries" to emptyList<Any>()), gallery)
    }

    @Test
    fun theRunsMatrixReadsAndItsTiersNest() {
        val path = requireNotNull(System.getProperty("izzyds.matrix")) { "a JVM run passes izzyds.matrix" }
        val m = readMatrix(path)
        val raw = parseJson(File(path).readText()) as Map<*, *>
        assertEquals((raw["configs"] as List<*>).size, m.configs.size)
        val nightly = selectConfigs(m, "nightly", emptyList())
        val pr = selectConfigs(m, "pr", emptyList())
        assertEquals(m.configs.filter { "nightly" in it.tiers }, nightly)
        assertTrue("every PR config is in the nightly run", nightly.containsAll(pr))
        assertTrue("a PR run renders the default brand only", pr.all { it.config.brand == m.defaultBrand })
    }

    @Test
    fun aNightlyRunOfOneBrandKeepsEveryPrConfig() {
        val m = parseMatrix(TWO_BRANDS)
        val izzyOnly = selectConfigs(m, "nightly", listOf("izzy"))
        assertFalse(izzyOnly.any { it.config.brand == "beta" })
        assertTrue(izzyOnly.containsAll(m.configs.filter { "pr" in it.tiers }))
        assertEquals(m.configs.filter { "nightly" in it.tiers }, selectConfigs(m, "nightly", emptyList()))
    }

    /** The emulator's side of the format (`IzzyDsGalleryA11yTest`), as far as it can be told without a device. */
    @Test
    fun anEmulatorResultReadsBackWithTheSameFactsAndNoVerdict() {
        val r = shot.copy(engine = "emulator", screenshot = ScreenshotRecord("screenshots/2dd75bcc82680353.png", roborazzi = null))
        val json = parseJson(resultJson(r)) as Map<*, *>
        assertEquals("emulator", json["engine"])
        assertEquals(r, resultFrom(json))
        val inactive = (json["a11y"] as List<*>).map { (it as Map<*, *>)["elementOrAncestorNotEnabled"] }
        assertEquals("every result says whether its element or an ancestor is not enabled", listOf(false, true, false), inactive)
        val atEdge = (json["a11y"] as List<*>).map { (it as Map<*, *>)["elementAgainstScrollableEdge"] }
        assertEquals("every result says whether its element is against a scrollable edge", listOf(true, false, false), atEdge)
        val sizes = (json["a11y"] as List<*>).map { (it as Map<*, *>)["elementFullSize"] }
        assertEquals("a known full size is written whole, an unknown one as null", listOf(mapOf("width" to 101L, "height" to 48L, "cut" to true), null, null), sizes)
        val names = (json["a11y"] as List<*>).map { (it as Map<*, *>)["elementName"] }
        assertEquals("a name is written with how many elements have it, none as null", listOf(mapOf("name" to "ds.open \"1\"", "count" to 2L), null, null), names)
        val places = (json["a11y"] as List<*>).map { a -> listOf("elementKind", "elementWindow", "elementPlace", "elementUnplaced", "elementId").map((a as Map<*, *>)::get) }
        assertEquals("every result says what its label is, its element's window, and its place or why it has none, and its number", listOf(listOf("name", 2L, 2L, null, 5L), listOf("class", 1L, null, "virtual", 7L), listOf("none", 1L, null, null, null)), places)
    }

    /** An element's full size is recorded only when one Compose node alone can be the one ATF means. */
    @Test
    fun aFullSizeComesFromTheOneNodeThatMatchesAndNeverFromOneOfSeveral() {
        val at = ScreenBounds(154, 2314, 431, 2340) // test input, as are the sizes
        fun node(bounds: ScreenBounds = at, text: String = "", clickable: Boolean = true, width: Int = 101) =
            ComposeNode(bounds, text, clickable, FullSize(width, 48, cut = true))
        val other = node(bounds = at.copy(top = 2300), width = 1)
        fun sizeAt(vararg nodes: ComposeNode, text: String = "", clickable: Boolean = true) = fullSizeOf(at, text, clickable, nodes.toList())

        assertEquals(FullSize(101, 48, cut = true), sizeAt(other, node()))
        assertEquals("the text tells two nodes of the same bounds apart", FullSize(2, 48, cut = true), sizeAt(node(text = "a"), node(text = "b", width = 2), text = "b"))
        assertEquals("the click action does too", FullSize(101, 48, cut = true), sizeAt(node(clickable = false, width = 2), node()))
        assertNull("no node has these bounds (a touch area its neighbour's overlaps)", sizeAt(other))
        assertNull("no node has this text", sizeAt(node(text = "a"), text = "b"))
        assertNull("two nodes with the same bounds and text: neither is taken", sizeAt(node(), node(width = 2)))
        assertNull("a text is not the clickable that covers it", sizeAt(node(), clickable = false))
        assertNull("nor is a clickable the text it covers", sizeAt(node(clickable = false)))
        assertEquals("each has its own", FullSize(101, 48, cut = true), sizeAt(node(width = 2), node(clickable = false), clickable = false))
    }

    @Test
    fun anEmulatorRunRendersTheGallerysEntriesOfItsComponentsInEveryConfigurationOnce() {
        val configs = selectConfigs(parseMatrix(TWO_BRANDS), "nightly", emptyList())
        val gallery = listOf("Button" to "default", "Button" to "focus", "ServicesList" to "default") // test input
        val all = galleryUnits(gallery, emptySet(), configs)
        assertEquals(gallery.flatMap { (c, s) -> configs.map { Triple(c, s, it.key) } }, all.map { Triple(it.component, it.state, it.config.key) })
        assertEquals(setOf("Button"), galleryUnits(gallery, setOf("Button"), configs).map { it.component }.toSet())
        val e = assertThrows(IllegalStateException::class.java) { galleryUnits(gallery + ("Button" to "focus"), emptySet(), configs) }
        assertTrue("${e.message}", e.message.orEmpty().contains("(Button, focus)"))
    }

    @Test
    fun anEmulatorRunsListIsReadWholeOrRefused() {
        assertEquals(emptyList<String>(), runnerNames("izzyds.components", null))
        assertEquals(emptyList<String>(), runnerNames("izzyds.components", ""))
        assertEquals(listOf("Button", "Card2"), runnerNames("izzyds.components", "Button:Card2"))
        assertEquals(listOf("izzy", "beta-2"), runnerNames("izzyds.brands", "izzy:beta-2"))
        for (bad in listOf("Button,Card", "Button:", ":Button", "Button::Card", "Button: Card", "Button Card", ":", " ")) {
            val e = assertThrows("\"$bad\"", IllegalStateException::class.java) { runnerNames("izzyds.components", bad) }
            assertTrue("${e.message}", e.message.orEmpty().contains("izzyds.components") && e.message.orEmpty().contains("\"$bad\""))
        }
        // one name of another grammar refuses the whole list, valid names beside it or not
        for ((argument, bad) in listOf(
            "izzyds.components" to "Button:bad-name", "izzyds.components" to "button:Card", "izzyds.components" to "Button:Bad-Name",
            "izzyds.brands" to "izzy:BAD", "izzyds.brands" to "Izzy:beta-2", "izzyds.brands" to "izzy:2beta",
        )) {
            val e = assertThrows("$argument \"$bad\"", IllegalStateException::class.java) { runnerNames(argument, bad) }
            assertTrue("${e.message}", e.message.orEmpty().contains(argument) && e.message.orEmpty().contains("\"$bad\""))
        }
    }

    @Test
    fun aUnitThatRendersWithOtherSettingsSaysWhichAndOneWithItsOwnSaysNothing() {
        val fr = parseMatrix(TWO_BRANDS).configs.first { it.config.locale == "fr" }
        assertNull(settingsProblem(fr, settingsOf(fr)))
        assertEquals("locale en where izzy.light.ltr.default.fr has fr", settingsProblem(fr, settingsOf(fr) + ("locale" to "en")))
    }

    @Test
    fun jsonTextIsEscapedAndReadBack() {
        val s = "a\"b\\c\n\t\u0000\u001f\u2028é\uD83D\uDE00/"
        assertEquals(s, parseJson(jsonString(s)))
        assertNull(parseJson("null"))
        assertEquals(listOf(1L, -2.5, true, "x"), parseJson(" [1, -2.5e0 , true, \"x\"] "))
    }

    /**
     * Every Roborazzi symbol the tester copies its verdict from, named here so an upgrade that renames or removes one
     * fails this test's compile, not a run.
     */
    @OptIn(ExperimentalRoborazziApi::class)
    @Test
    fun theRoborazziSymbolsTheTesterReadsExist() {
        val types = listOf(CaptureResult.Added::class, CaptureResult.Changed::class, CaptureResult.Unchanged::class, CaptureResult.Recorded::class)
        assertEquals(4, types.size)
        val read: List<(CaptureResult) -> Any?> = listOf({ it.type }, { it.goldenFile }, { it.actualFile }, { it.compareFile }, { (it as CaptureResult.Changed).diffPercentage })
        assertEquals(5, read.size)
        val reporter: RoborazziOptions.CaptureResultReporter = RoborazziOptions.CaptureResultReporter.DefaultCaptureResultReporter()
        val report = RoborazziOptions.ReportOptions(captureResultReporter = reporter)
        assertEquals(reporter, report.captureResultReporter)
        // named, not built: RoborazziOptions() reads Roborazzi's Android context, which needs Robolectric
        val copy: (RoborazziOptions, RoborazziOptions.ReportOptions) -> RoborazziOptions = { o, r ->
            o.copy(reportOptions = r, compareOptions = o.compareOptions.copy(outputDirectoryPath = o.compareOptions.outputDirectoryPath))
        }
        assertTrue(copy.toString().isNotEmpty())
    }

    private companion object {
        /** test input: a two-brand matrix in Task 4's shape */
        val TWO_BRANDS = """
            {"version":1,"defaultBrand":"izzy","brands":["izzy","beta"],"appearances":["light"],"configs":[
             {"key":"izzy.light.ltr.default.en","config":{"brand":"izzy","appearance":"light","direction":"ltr","textSize":"default","locale":"en"},
              "qualifier":"en","fontScale":1,"night":false,"tiers":["pr","nightly"],"screenshotEngine":"jvm"},
             {"key":"izzy.light.ltr.default.fr","config":{"brand":"izzy","appearance":"light","direction":"ltr","textSize":"default","locale":"fr"},
              "qualifier":"fr","fontScale":1,"night":false,"tiers":["nightly"],"screenshotEngine":"jvm"},
             {"key":"beta.light.ltr.default.en","config":{"brand":"beta","appearance":"light","direction":"ltr","textSize":"default","locale":"en"},
              "qualifier":"en","fontScale":1,"night":false,"tiers":["nightly"],"screenshotEngine":"jvm"}]}
        """.trimIndent()
    }
}
