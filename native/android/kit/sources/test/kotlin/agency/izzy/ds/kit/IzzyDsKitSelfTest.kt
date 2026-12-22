package agency.izzy.ds.kit

import com.github.takahirom.roborazzi.CaptureResult
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.RoborazziOptions
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
            AtfResult("TouchTargetSizeCheck", "ERROR", 3, "class:android.view.View#5", false, "This item's size is 30dp x 30dp. \"Consider\"\n\u0007"),
            AtfResult("TextContrastCheck", "WARNING", 11, "class:android.widget.TextView#7", true, "test input"),
            AtfResult("ClickableSpanCheck", "NOT_RUN", 6, "none", false, "test input"),
        ),
        a11yCompleted = true, a11yChecksRun = 13, pseudoApplied = true, error = null,
    ) // test input

    @Test
    fun aWrittenResultReadsBackFieldForField() {
        val dir = temp.newFolder("run")
        val failed = shot.copy(state = "default", screenshot = null, a11y = null, a11yCompleted = null, a11yChecksRun = null, pseudoApplied = null, error = "java.lang.IllegalStateException: test input")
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
