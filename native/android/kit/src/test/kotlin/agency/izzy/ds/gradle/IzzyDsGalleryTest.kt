package agency.izzy.ds.gradle

import groovy.json.JsonSlurper
import java.io.File
import org.gradle.testkit.runner.TaskOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The gallery activity (P07, P17), through the Robolectric test in src/test/fixtures/gallery (a test input). */
class IzzyDsGalleryTest : KitFixtureTest() {
    @Test
    fun theGalleryChecksAllFourSelectorsAndNeverInitialisesAWrongClass() {
        val app = fixture("minimal-app", "gallery")
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        val test = ":testDebugUnitTest"
        val result = build(app, test, "--tests", "agency.izzy.ds.fixture.GalleryActivityTest", "-Pizzyds.run=g1")
        assertEquals(TaskOutcome.SUCCESS, result.task(test)?.outcome)
        val xml = File(app, "build/test-results/testDebugUnitTest/TEST-agency.izzy.ds.fixture.GalleryActivityTest.xml").readText()
        assertEquals("tests=\"8\"", Regex("tests=\"\\d+\"").find(xml)?.value)
    }

    /**
     * Plan 6 Task 22's note of 2026-12-08: with the preview tester shipped, an unfiltered unit test run of an app with the
     * kit passes, and the tester writes the run's record, plan, gallery and results into `<izzyds.out>/<izzyds.run>/`.
     * The fixture's one preview (`@DsMatrix`, two configurations) is in the pull request tier once; the app has
     * ui-tooling-preview only as the kit wires it (compile-only), so this also sees the kit put it on the run's classpath.
     */
    @Test
    fun anUnfilteredTestRunPassesAndWritesTheRunRecordThePlanTheGalleryAndTheResult() {
        val app = fixture("minimal-app", "gallery-unfiltered")
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        val out = File(app, "../out")
        val test = ":testDebugUnitTest"
        val result = build(app, test, "-Pizzyds.run=u1", "-Pizzyds.out=${out.absolutePath}", RECORD)
        assertEquals(TaskOutcome.SUCCESS, result.task(test)?.outcome)
        val run = File(out, "u1")
        val names = run.list().orEmpty().sorted()
        val planned = names.filter { it.matches(Regex("planned-[0-9a-f-]{36}\\.json")) }
        val gallery = names.filter { it.matches(Regex("gallery-[0-9a-f-]{36}\\.json")) }
        assertEquals("one plan, one gallery, the run record and the results, nothing else: $names", 1, planned.size)
        assertEquals("one gallery: $names", 1, gallery.size)
        assertEquals((gallery + planned + listOf("module.json", "results")).sorted(), names)
        assertEquals(
            "{\"version\":1,\"run\":\"u1\",\"engine\":\"jvm\",\"planned\":[{\"component\":\"fixture-card\",\"state\":\"default\",\"matrixKey\":\"izzy.dark.ltr.largest.en\"}]}",
            File(run, planned.single()).readText().trim(),
        )
        assertEquals(
            "{\"version\":1,\"run\":\"u1\",\"entries\":[{\"component\":\"fixture-card\",\"state\":\"default\"}]}",
            File(run, gallery.single()).readText().trim(),
        )
        assertEquals("one result: ${File(run, "results").list()?.toList()}", 1, File(run, "results").list()?.size)
        val xml = File(app, "build/test-results/testDebugUnitTest").listFiles().orEmpty().map { it.name }.sorted()
        assertTrue("the fixture's own test ran too: $xml", "TEST-agency.izzy.ds.fixture.GalleryActivityTest.xml" in xml)
    }

    /**
     * The preview scanner needs `@Preview`'s class at run time, and finds no preview in silence without it: a build that
     * takes the library off the unit test's runtime classpath (here an exclude, as the kit's plugin itself always adds it
     * in a JVM run) stops the run with a message naming the library and the classpath.
     */
    @Test
    fun aRunWithoutThePreviewLibraryAtRunTimeFailsAndSaysWhy() {
        val app = fixture("minimal-app", "gallery-no-preview-library") {
            it + "\nconfigurations.matching { it.name == \"debugUnitTestRuntimeClasspath\" }.configureEach {\n" +
                "    exclude(group = \"androidx.compose.ui\", module = \"ui-tooling-preview\")\n}\n"
        }
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        val out = File(app, "../out")
        fail(app, ":testDebugUnitTest", "-Pizzyds.run=x1", "-Pizzyds.out=${out.absolutePath}")
        val xml = File(app, "build/test-results/testDebugUnitTest/TEST-com.github.takahirom.roborazzi.RoborazziPreviewParameterizedTests.xml").readText()
        assertTrue(
            xml,
            "izzy-ds: androidx.compose.ui.tooling.preview.Preview is not on the unit test&apos;s runtime classpath" in xml ||
                "izzy-ds: androidx.compose.ui.tooling.preview.Preview is not on the unit test's runtime classpath" in xml,
        )
        assertTrue(xml, "androidx.compose.ui:ui-tooling-preview" in xml)
    }

    /** An app that has the preview library itself, as Android Studio's template does, gets one version of it in a run. */
    @Test
    fun anAppWithThePreviewLibraryGetsOneVersionOfItInARun() {
        val app = fixture("minimal-app", "gallery-own-preview-library") {
            it.replace(
                "    testImplementation(\"junit:junit:4.13.2\")",
                "    testImplementation(\"junit:junit:4.13.2\")\n    debugImplementation(\"androidx.compose.ui:ui-tooling-preview\")",
            )
        }
        val result = build(app, ":dependencies", "--configuration", "debugUnitTestRuntimeClasspath", "-Pizzyds.run=d1")
        val lines = result.output.lines().filter { "androidx.compose.ui:ui-tooling-preview" in it }
        val versions = lines.mapNotNull { Regex("ui-tooling-preview(?::[^ ]*)? -> ([0-9][^ ]*)|ui-tooling-preview:([0-9][^ ]*)").find(it) }
            .map { m -> m.groupValues.drop(1).first { v -> v.isNotEmpty() } }.toSet()
        println("izzy-ds preview library in a run: $lines")
        assertEquals("one resolved version in: $lines", 1, versions.size)
        assertTrue("nothing unresolved in: $lines", lines.none { "FAILED" in it })
    }

    /**
     * A run that started leaves its plan and its gallery whatever the number of previews it selects (the format's README):
     * with none selected the plan lists no unit, so the stage tells "nothing to render" from "the test task did not run".
     */
    @Test
    fun aRunThatSelectsNoPreviewStillWritesItsEmptyPlanAndItsGallery() {
        val app = fixture("minimal-app", "gallery-none-selected")
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        val out = File(app, "../out")
        val test = ":testDebugUnitTest"
        val result = build(app, test, "-Pizzyds.run=n1", "-Pizzyds.out=${out.absolutePath}", RECORD, "-Pizzyds.components=no-such-component")
        assertEquals(TaskOutcome.SUCCESS, result.task(test)?.outcome)
        val run = File(out, "n1")
        val names = run.list().orEmpty().sorted()
        val planned = names.filter { it.matches(Regex("planned-[0-9a-f-]{36}\\.json")) }
        val gallery = names.filter { it.matches(Regex("gallery-[0-9a-f-]{36}\\.json")) }
        assertEquals("one plan: $names", 1, planned.size)
        assertEquals("one gallery: $names", 1, gallery.size)
        assertEquals((gallery + planned + listOf("module.json")).sorted(), names)
        assertEquals("{\"version\":1,\"run\":\"n1\",\"engine\":\"jvm\",\"planned\":[]}", File(run, planned.single()).readText().trim())
        assertEquals(
            "{\"version\":1,\"run\":\"n1\",\"entries\":[{\"component\":\"fixture-card\",\"state\":\"default\"}]}",
            File(run, gallery.single()).readText().trim(),
        )
    }

    /**
     * Right to left is part of what the kit checks: an app whose manifest does not declare `android:supportsRtl` lays an
     * `ar-XB` configuration out left to right, and the kit's capability test fails saying so, with the attribute and
     * where it goes.
     */
    @Test
    fun anAppWithoutSupportsRtlFailsTheArXbCaseNamingTheManifestAttribute() {
        val app = fixture("minimal-app", "gallery-no-rtl")
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        File(app, "src/main/AndroidManifest.xml").writeText(
            "<manifest xmlns:android=\"http://schemas.android.com/apk/res/android\">\n    <application />\n</manifest>\n",
        )
        fail(app, ":testDebugUnitTest", "--tests", "agency.izzy.ds.kit.IzzyDsJvmCapabilityTest", "-Pizzyds.run=r1")
        val xml = File(app, "build/test-results/testDebugUnitTest/TEST-agency.izzy.ds.kit.IzzyDsJvmCapabilityTest.xml").readText()
            .replace("&quot;", "\"").replace("&lt;", "<").replace("&gt;", ">").replace("&apos;", "'").replace("&amp;", "&")
        val failures = Regex("<testcase name=\"(\\w+)\"[^>]*>\\s*<failure").findAll(xml).map { it.groupValues[1] }.toList()
        assertEquals(listOf("arXb"), failures)
        assertTrue(
            xml,
            "ar-XB laid Compose out left to right: the app's manifest does not declare right-to-left support; add " +
                "android:supportsRtl=\"true\" to the <application> element of src/main/AndroidManifest.xml" in xml,
        )
    }

    /** The gallery fixture with the previews of `gallery-units/` beside its own. */
    private fun unitsApp(case: String): File {
        val app = fixture("minimal-app", case)
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        File(fixtures, "gallery-units/app").copyRecursively(app, overwrite = true)
        File(fixtures, "element-order").copyRecursively(File(app, "src/test/kotlin"))
        return app
    }

    /** Runs the fixture's previews of [components] as izzy-ds does and returns each result's text, by `component/state/key`. */
    private fun compare(app: File, run: String, vararg args: String): Map<String, String> {
        val out = File(app, "../out").canonicalFile
        build(app, ":compareRoborazziDebug", "-Pizzyds.run=$run", "-Pizzyds.out=${out.path}", "-Pizzyds.a11y=jvm", *args)
        fun field(text: String, name: String) = checkNotNull(Regex("\"$name\":\"([^\"]*)\"").find(text)) { "$name in $text" }.groupValues[1]
        return File(out, "$run/results").listFiles().orEmpty().map { it.readText() }
            .associateBy { "${field(it, "component")}/${field(it, "state")}/${field(it, "matrixKey")}" }
    }

    /** A result's text as JSON: a test that asks for a key by name does not depend on which key is written last. */
    private fun parsed(result: String): Map<*, *> = JsonSlurper().parseText(result) as Map<*, *>

    @Suppress("UNCHECKED_CAST")
    private fun objects(list: Any?): List<Map<String, Any?>> = list as List<Map<String, Any?>>

    /**
     * The contrast of each text is in the unit's result, also in CI's run, which leaves ATF to the emulator (issue #167).
     * What one text gives is the fixture's TextContrastTest, which every run of these previews runs too.
     */
    @Test
    fun theResultHoldsTheMeasuredContrastOfTheTextInEveryWindow() {
        val app = unitsApp("text-contrast")
        val results = compare(app, "tc1", "-Pizzyds.components=fixture-contrast", "-Pizzyds.a11y=off")
        fun contrastOf(state: String): Map<*, *> {
            val result = results.getValue("fixture-contrast/$state/izzy.light.ltr.default.en")
            val contrast = parsed(result).also { assertEquals(result, null, it["a11y"]) }["textContrast"] as Map<*, *>
            return contrast.also { assertEquals(result, 0, it["strayPixels"]) }
        }
        fun List<Map<String, Any?>>.saying(text: String) = single { it["text"] == text }
        val screen = contrastOf("screen")
        val weak = objects(screen["texts"]).saying("weak")
        assertEquals("$weak", listOf(1, "#999999", "#ffffff"), listOf("window", "foreground", "background").map(weak::get))
        assertEquals("$weak", 2.849, (weak["ratio"] as Number).toDouble(), 0.001)
        assertEquals("$weak", mapOf("name" to "weak-text", "count" to 1, "texts" to 1), weak["elementName"])
        assertEquals("drawn-differently", objects(screen["notVerified"]).saying("blurred")["reason"])
        val scrim = objects(contrastOf("dialog")["texts"]).saying("black on the scrim")
        assertEquals("$scrim", listOf(2, "#000000", "#666666"), listOf("window", "foreground", "background").map(scrim::get))
        assertEquals("$scrim", 3.66, (scrim["ratio"] as Number).toDouble(), 0.005)
        val planted = File(app, "build/test-results/testDebugUnitTest/TEST-agency.izzy.ds.fixture.TextContrastTest.xml").readText()
        assertTrue(planted.take(400), "tests=\"58\"" in planted && "failures=\"0\"" in planted && "skipped=\"0\"" in planted)
    }

    /**
     * The result's `diffPercentage` is in percent (0 to 100), as the format's README says and izzy-ds prints it; Roborazzi
     * reports the fraction of differing pixels. The golden is the preview's own capture with 100 pixels painted red.
     */
    @Test
    fun aChangedCaptureReportsThePercentageOfItsPixelsThatDiffer() {
        val app = unitsApp("gallery-changed")
        val unit = "fixture-square/default/izzy.light.ltr.default.en"
        val first = compare(app, "c1", "-Pizzyds.components=fixture-square").getValue(unit)
        assertTrue(first, "\"type\":\"added\"" in first)
        val capture = File(app, "../out/c1/screenshots").listFiles().orEmpty().single()
        val image = javax.imageio.ImageIO.read(capture)
        for (x in 0 until 10) for (y in 0 until 10) image.setRGB(x, y, 0xFFFF0000.toInt())
        val golden = File(app, "src/test/screenshots/$unit.png")
        golden.parentFile.mkdirs()
        javax.imageio.ImageIO.write(image, "png", golden)

        val second = compare(app, "c2", "-Pizzyds.components=fixture-square").getValue(unit)
        assertTrue(second, "\"type\":\"changed\"" in second)
        val percentage = checkNotNull(Regex("\"diffPercentage\":([0-9.eE-]+)").find(second)) { second }.groupValues[1].toDouble()
        println("izzy-ds changed capture: ${image.width}x${image.height}, 100 pixels differ, diffPercentage $percentage")
        assertEquals(100.0 * 100 / (image.width * image.height), percentage, 1e-5)
    }

    /**
     * The framework reads the JVM's default locale to decide whether its English-only link check runs: a French preview
     * says so (`LinkPurposeUnclearCheck` 1, "does not apply"), an English one is judged, whatever ran before it.
     */
    @Test
    fun theLinkCheckRunsOnAnEnglishPreviewAndNotOnAFrenchOne() {
        val app = unitsApp("gallery-locale")
        val results = compare(app, "l1", "-Pizzyds.tier=nightly", "-Pizzyds.components=fixture-link")
        fun linkCheck(key: String) = Regex("\"check\":\"LinkPurposeUnclearCheck\",\"type\":\"(\\w+)\",\"id\":(\\d+)")
            .findAll(results.getValue("fixture-link/default/$key")).map { "${it.groupValues[1]} ${it.groupValues[2]}" }.toSet()
        println("izzy-ds link check: ${results.keys.associateWith { linkCheck(it.substringAfterLast('/')) }}")
        assertEquals(setOf("NOT_RUN 1"), linkCheck("izzy.light.ltr.default.fr"))
        for (key in listOf("izzy.light.ltr.default.en", "izzy.light.ltr.largest.en")) {
            assertTrue("$key: ${linkCheck(key)}", linkCheck(key).any { it.startsWith("WARNING") })
        }
    }

    /** Component and state name folders of the goldens, which people look at: a name longer than a folder's can be is refused by name. */
    @Test
    fun aNameTooLongForAFolderIsRefusedAndTheLongestOneIsNot() {
        val app = unitsApp("gallery-long-name")
        val results = compare(app, "n1", "-Pizzyds.components=fixture-long").mapKeys { it.key.split('/')[1].length }
        assertEquals(setOf(255, 256), results.keys)
        assertTrue(results.getValue(255), "\"error\":null" in results.getValue(255) && "\"type\":\"added\"" in results.getValue(255))
        assertTrue(results.getValue(256), "is 256 bytes long, and a folder's name has at most 255" in results.getValue(256))
    }

    /**
     * Two names that differ only in case would share a folder of the goldens on macOS and Windows and not on Linux: the
     * run stops and names them, for a component and for a state. It does so whatever the run renders: here only one of the
     * two components, and a tier without the second state's configuration, since a run of the rest uses the same folder.
     */
    @Test
    fun namesThatDifferOnlyInCaseStopTheRunAndAreNamed() {
        val app = unitsApp("gallery-name-case")
        File(fixtures, "gallery-name-case/app").copyRecursively(app, overwrite = true)
        fail(app, ":compareRoborazziDebug", "-Pizzyds.run=k1", "-Pizzyds.out=${File(app, "../out").canonicalPath}",
            "-Pizzyds.tier=pr", "-Pizzyds.components=fixture-case")
        val xml = File(app, "build/test-results/testDebugUnitTest/TEST-agency.izzy.ds.kit.IzzyDsRunStartTest.xml").readText()
        assertTrue(xml, "izzy-ds: names that differ only in case share a folder of the goldens on macOS and Windows: " in xml)
        assertTrue(xml, "component fixture-Case, fixture-case" in xml)
        assertTrue(xml, "state fixture-state-case/Hover, fixture-state-case/hover" in xml)
    }

    /**
     * A preview whose name is a configuration's is that configuration only when it renders with its settings: one that
     * differs is an error that names the preview and the setting, with no picture and no accessibility result.
     */
    @Test
    fun aPreviewThatBorrowsAConfigurationsNameIsRefusedUnlessItHasItsSettings() {
        val app = unitsApp("gallery-borrowed")
        val results = compare(app, "b1", "-Pizzyds.tier=nightly", "-Pizzyds.components=fixture-borrowed,fixture-card")
            .mapKeys { it.key.removePrefix("fixture-borrowed/") }
        fun error(unit: String) = Regex("\"error\":(null|\"(?:[^\"\\\\]|\\\\.)*\")").find(results.getValue(unit))!!.groupValues[1]
        assertEquals("null", error("same/izzy.dark.ltr.largest.en"))
        assertEquals("a preview with no locale renders in English", "null", error("no-locale/izzy.light.ltr.default.en"))
        for (own in listOf("fixture-card/default/izzy.light.ltr.default.fr", "fixture-card/default/izzy.dark.ltr.largest.en")) assertEquals("null", error(own))
        val refused = mapOf(
            "font-scale/izzy.dark.ltr.largest.en" to "FixtureBorrowedFontScale renders with font scale 1.0 where izzy.dark.ltr.largest.en has 2.0;",
            "night-mode/izzy.dark.ltr.largest.en" to "FixtureBorrowedNightMode renders with night mode off where izzy.dark.ltr.largest.en has on;",
            "locale/izzy.light.ltr.default.fr" to "FixtureBorrowedLocale renders with locale en where izzy.light.ltr.default.fr has fr;",
            "direction/izzy.light.rtl.default.ar-XB" to
                "FixtureBorrowedDirection renders with locale en where izzy.light.rtl.default.ar-XB has ar-XB, direction ltr where it has rtl;",
        )
        for ((unit, message) in refused) {
            assertTrue("$unit: ${error(unit)}", message in error(unit))
            assertTrue(unit, "\"screenshot\":null,\"a11y\":null" in results.getValue(unit))
        }
    }

    /**
     * What `@DsMatrix` generates is never refused: the matrix and the annotation are the generator's own, for a locale in
     * every form an Android qualifier has, at both text sizes, in light and dark. A tag with an extension keeps it in the
     * configuration's name and renders without it, as the generated note says.
     */
    @Test
    fun aGeneratedPreviewIsNeverRefusedWhateverItsLocalesForm() {
        val app = fixture("minimal-app", "gallery-locales")
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        File(fixtures, "gallery-locales/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        val results = compare(app, "g1", "-Pizzyds.tier=nightly")
        val keys = Regex("\"key\": *\"([^\"]+)\"").findAll(File(app, "../tokens/izzy-ds-render-matrix.json").readText()).map { it.groupValues[1] }.toSet()
        assertTrue("$keys", "izzy.light.rtl.default.ar-EG-u-nu-latn" in keys && "izzy.dark.rtl.largest.az-Arab" in keys)
        assertEquals(keys, results.keys.map { it.removePrefix("fixture-card/default/") }.toSet())
        val errors = results.mapValues { (_, text) -> Regex("\"error\":(null|\"(?:[^\"\\\\]|\\\\.)*\")").find(text)!!.groupValues[1] }.filterValues { it != "null" }
        assertEquals("no generated preview is refused", emptyMap<String, String>(), errors)
    }

    /**
     * A comparing run's captures, its pictures of the differences and its reports are in its own folder: nothing of a
     * capture is in the module's folder, where another run would find it, and a golden is read and never written. One
     * preview has a golden of another picture and the other has none. (`results-summary.json` and the HTML report are the
     * Roborazzi Gradle plugin's own, written once per task and with no capture in them.)
     */
    @Test
    fun aComparingRunWritesItsPicturesInItsOwnFolderOnly() {
        val app = unitsApp("gallery-contained")
        val golden = File(app, "src/test/screenshots/fixture-square/default/izzy.light.ltr.default.en.png")
        golden.parentFile.mkdirs()
        javax.imageio.ImageIO.write(java.awt.image.BufferedImage(275, 275, java.awt.image.BufferedImage.TYPE_INT_ARGB), "png", golden)
        val before = golden.readBytes()
        val results = compare(app, "o1", "-Pizzyds.components=fixture-square,fixture-card")
        assertTrue("$results", "\"type\":\"changed\"" in results.getValue("fixture-square/default/izzy.light.ltr.default.en"))
        assertTrue("$results", "\"type\":\"added\"" in results.getValue("fixture-card/default/izzy.dark.ltr.largest.en"))

        val run = File(app, "../out/o1").canonicalFile
        val reported = results.values.flatMap { Regex("\"(?:actual|compare)\":\"([^\"]+)\"").findAll(it).map { m -> File(m.groupValues[1]) } }
        assertTrue("the run names its pictures: $results", reported.size >= 3)
        for (file in reported) {
            assertTrue("$file is a file", file.isFile)
            assertTrue("$file is in the run's folder", file.canonicalFile.startsWith(run))
        }
        val outside = app.canonicalFile.walk().filter { it.isFile }.map { it.relativeTo(app.canonicalFile).path }
            .filter { Regex("_(actual|compare)\\.").containsMatchIn(it) || Regex("^build/(outputs|test-results)/roborazzi/").containsMatchIn(it) }
            .filterNot { it.endsWith("/results-summary.json") }.toList()
        assertEquals("nothing of a capture in the module's folder", emptyList<String>(), outside)
        assertEquals("no golden is written", listOf(golden), File(app, "src/test/screenshots").walk().filter { it.isFile }.toList())
        assertTrue("the golden is as it was", before.contentEquals(golden.readBytes()))
    }

    /**
     * The name a spec's exception may call a finding's element by, with how many elements of all the unit's windows have it
     * (#173), and the element's place among those of its window with that name. It is printed by that name too, a tag as much as
     * a resource name, with `testTagsAsResourceId` or without (#235).
     */
    @Test
    fun aFindingSaysItsElementsOwnNameAndHowManyElementsHaveIt() {
        val app = unitsApp("gallery-names")
        val text = compare(app, "n1", "-Pizzyds.components=fixture-names").getValue("fixture-names/default/izzy.light.ltr.default.en")
        assertTrue(text, "\"a11yCompleted\":true" in text && "\"error\":null" in text)
        val small = objects(parsed(text)["a11y"]).filter { it["check"] == "TouchTargetSizeCheck" && it["type"] == "ERROR" }
        val names = small.map { a ->
            val own = a.getValue("elementName") as Map<*, *>?
            assertEquals("$a", if (own == null) "class" else "name", a["elementKind"])
            if (own != null) assertEquals(own["name"], "${a["element"]}".take(201)) // the name is cut, what is printed is not
            val name = own?.let { "${it["name"]} ${it["count"]}" } ?: "none"
            a.getValue("elementPlace")?.let { "$name at $it" } ?: name
        }
        println("izzy-ds names: $names")
        val order = File(app, "build/test-results/testDebugUnitTest/TEST-agency.izzy.ds.fixture.ElementOrderTest.xml").readText()
        assertTrue(order.take(400), "tests=\"6\"" in order && "failures=\"0\"" in order && "errors=\"0\"" in order && "skipped=\"0\"" in order)
        val expected = listOf(
            "alone 1 at 1", "in-both-windows 2 at 1", "in-both-windows 2 at 1", "in-the-dialog 1 at 1", "none", "one-off-the-screen 2 at 1",
            "android:id/button1 1 at 1",
            "android:id/button2 2", "android:id/button2 2 at 1", // the drawn button is counted too, and no tree of views places it
            "twice 3 at 2", "twice 3 at 3", // the large one fails nothing and keeps its place
            "${"n".repeat(201)} 1 at 1", // a name over the limit is cut to one character more
        )
        assertEquals(text, expected.sorted(), names.sorted())
    }

    /**
     * Which element a finding is on, where several have its name or one is named like a name izzy-ds makes (issue #214): the
     * window, the place among the elements of the window with that name that are there, judged or not, and their number.
     */
    @Test
    fun aFindingSaysWhichOfTheElementsOfItsNameItIsOn() {
        val results = compare(unitsApp("gallery-shared-names"), "s1", "-Pizzyds.components=fixture-shared-names")
        fun small(state: String): List<String> {
            val text = results.getValue("fixture-shared-names/$state/izzy.light.ltr.default.en")
            assertTrue(text, "\"a11yCompleted\":true" in text && "\"error\":null" in text)
            return objects(parsed(text)["a11y"]).filter { it["check"] == "TouchTargetSizeCheck" && it["type"] == "ERROR" }.map { a ->
                val count = (a["elementName"] as Map<*, *>?)?.get("count")
                "${a["elementKind"]} ${"${a["element"]}".replace(Regex("#\\d+$"), "")} in ${a["elementWindow"]} at ${a["elementPlace"]} of $count ${a["elementUnplaced"] ?: "placed"}"
            }.sorted()
        }
        val states = listOf("scrolled-out", "hidden-view", "drawn-twice", "window-prefix", "numbering", "restless", "restless-tag", "restless-words", "unread-again", "window-opened", "empty-tag")
        val expected = mapOf(
            "scrolled-out" to listOf("name row in 1 at 2 of 2 placed"),
            "hidden-view" to listOf("name android:id/button3 in 1 at null of 2 virtual"),
            "drawn-twice" to List(2) { "name android:id/button3 in 1 at null of 2 virtual" },
            "window-prefix" to listOf("name row in 2 at 1 of 1 placed", "name window 2: row in 1 at 1 of 1 placed"),
            "numbering" to listOf("name row in 1 at 1 of 2 placed", "name row in 1 at 2 of 2 placed"),
            "restless" to listOf("name row in 1 at null of 1 tree-changed"),
            "restless-tag" to listOf("name row in 1 at null of 1 tree-changed"),
            "restless-words" to listOf("class class:test.Part in 1 at null of null element-changed", "name row in 1 at 1 of 1 placed"),
            "unread-again" to listOf("name row in 1 at null of 1 tree-unread"), // and the finding is there
            "window-opened" to listOf("name row in 1 at null of 1 windows-changed"),
            "empty-tag" to listOf("class class:android.view.View in 1 at null of null placed"),
        )
        assertEquals(expected.toString(), states.associateWith(::small).toString())
    }

    /** Each error of a result: its check, its element's whole name but for the number behind a class, and that one's window. */
    private fun errorsAndWindows(result: String): List<String> = objects(parsed(result)["a11y"]).filter { it["type"] == "ERROR" }
        .map { "${it["check"]} at ${"${it["element"]}".replace(Regex("#\\d+$"), "")} in ${it["elementWindow"]}" }

    /**
     * Roborazzi's picture shows every window a preview opens, so the accessibility run covers them too: the dialog and
     * the popup each hold a 30 dp target, and the content under them has no finding. An element of another window says so,
     * as each window numbers its elements from 0.
     */
    @Test
    fun aWindowThePreviewOpensIsCheckedToo() {
        val app = unitsApp("gallery-windows")
        val results = compare(app, "w1", "-Pizzyds.components=fixture-dialog,fixture-popup")
        for ((component, window) in listOf("fixture-dialog" to "in the dialog", "fixture-popup" to "in the popup")) {
            val text = results.getValue("$component/default/izzy.light.ltr.default.en")
            val errors = errorsAndWindows(text)
            println("izzy-ds $component ($window): $errors")
            assertEquals("$component: $text", listOf("TouchTargetSizeCheck at class:android.view.View in 2"), errors)
            assertTrue(text, "\"a11yCompleted\":true" in text && "\"error\":null" in text)
        }
    }

    /**
     * A window the framework can't read costs its own findings only: the ones of the windows before and after it stay,
     * the window is named with the reason, and the run is not a completed one. The picture is judged as ever.
     */
    @Test
    fun aWindowThatCannotBeReadLeavesTheOthersFindingsAndAnIncompleteRun() {
        val app = unitsApp("gallery-unreadable-window")
        val text = compare(app, "u1", "-Pizzyds.components=fixture-unreadable-dialog")
            .getValue("fixture-unreadable-dialog/default/izzy.light.ltr.default.en")
        val errors = errorsAndWindows(text)
        println("izzy-ds unreadable dialog: $errors")
        assertEquals(text, listOf("TouchTargetSizeCheck at class:android.view.View in 1", "TouchTargetSizeCheck at class:android.view.View in 3"), errors)
        assertTrue(text, "\"check\":\"WindowNotRead\",\"type\":\"NOT_RUN\",\"id\":0,\"element\":\"window 2\"" in text)
        assertTrue(text, "java.lang.IllegalStateException: the dialog cannot be read" in text)
        assertTrue(text, "\"a11yCompleted\":false" in text && "\"error\":null" in text && "\"type\":\"added\"" in text)
    }

    private companion object {
        /** As izzy-ds names the one record task of an invocation (the fixtures' app is the root project). */
        const val RECORD = "-Pizzyds.record=:izzyDsRunRecordDebugUnitTest"
    }
}
