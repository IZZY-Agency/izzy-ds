package agency.izzy.ds.gradle

import java.io.File
import java.util.zip.ZipFile
import org.gradle.testkit.runner.BuildResult
import org.gradle.testkit.runner.GradleRunner
import org.gradle.testkit.runner.TaskOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test

/**
 * Real Gradle builds of the fixtures under src/test/fixtures (test inputs), through TestKit with the kit on the plugin
 * classpath. They need the Android SDK; without ANDROID_HOME every test is skipped with that reason.
 */
class IzzyDsAndroidPluginTest {
    private val fixtures = File(System.getProperty("izzyds.kitTest.fixtures"))
    private val work = File(System.getProperty("izzyds.kitTest.work"))
    private val testKitDir = File(System.getProperty("izzyds.kitTest.testKitDir"))

    @Before
    fun needsAndroidSdk() {
        val sdk = System.getenv("ANDROID_HOME")?.takeIf { it.isNotEmpty() }
        assumeTrue("ANDROID_HOME is not set: the kit's fixture builds need the Android SDK", sdk != null && File(sdk).isDirectory)
    }

    // A fresh copy of the fixture and of tokens/ under build/fixture-runs/<case>/, so the builds write nothing here.
    private fun fixture(name: String, case: String, edit: (String) -> String = { it }): File {
        val root = File(work, case)
        root.deleteRecursively()
        File(fixtures, name).copyRecursively(File(root, name))
        File(fixtures, "tokens").copyRecursively(File(root, "tokens"))
        val build = File(root, "$name/build.gradle.kts")
        build.writeText(edit(build.readText()))
        return File(root, name)
    }

    private fun runner(dir: File, vararg args: String): GradleRunner = GradleRunner.create()
        .withProjectDir(dir)
        .withTestKitDir(testKitDir)
        .withPluginClasspath()
        .withArguments(*args, "--console=plain", "--stacktrace")
        .forwardOutput()

    private fun build(dir: File, vararg args: String): BuildResult = runner(dir, *args).build()

    private fun fail(dir: File, vararg args: String): BuildResult = runner(dir, *args).buildAndFail()

    private fun diagnosticsLine(result: BuildResult): String {
        val lines = result.output.lines().filter { it.startsWith("{\"pseudoLocales\"") }
        assertEquals("exactly one diagnostics line in:\n${result.output}", 1, lines.size)
        return lines.single()
    }

    @Test
    fun diagnosticsWithIzzyDsLint() {
        val app = fixture("minimal-app", "diagnostics-lint")
        val line = diagnosticsLine(build(app, "izzyDsDiagnostics", "-Pizzyds.lint=true"))
        assertEquals(
            "{\"pseudoLocales\":{\"debug\":true},\"includeAndroidResources\":true,\"lintBaseline\":null," +
                "\"lintCheckOnly\":[\"HardcodedText\"],\"tokensDir\":\"../tokens/kotlin\",\"roborazziPreviewTests\":true," +
                "\"robolectricSdk\":35,\"tester\":\"agency.izzy.ds.kit.IzzyDsPreviewTester\"}",
            line,
        )
    }

    // The source stage's Lint run: checkOnly, the report at the path it names, absolute paths, and a new path runs again.
    @Test
    fun izzyDsLintWritesTheReportToLintOut() {
        val app = fixture("minimal-app", "lint-out")
        fun lint(out: File) = build(app, ":lintDebug", "-Pizzyds.lint=true", "-Pizzyds.lintChecks=HardcodedText", "-Pizzyds.lintOut=${out.absolutePath}")
        val first = File(app, "../run-1/lint.xml")
        val second = File(app, "../run-2/lint.xml")
        assertEquals(TaskOutcome.SUCCESS, lint(first).task(":izzyDsLintReportDebug")?.outcome)
        val report = first.readText()
        assertTrue(report, report.contains("id=\"HardcodedText\""))
        val layout = File(app, "src/main/res/layout/izzy_fixture_greeting.xml")
        assertTrue(report, report.contains("file=\"${layout.canonicalPath}\"") || report.contains("file=\"${layout.absolutePath}\""))
        // checkOnly: HardcodedText is the only issue id (UnusedResources would otherwise flag the layout)
        assertEquals(setOf("HardcodedText"), Regex("<issue\\s+id=\"([^\"]+)\"").findAll(report).map { it.groupValues[1] }.toSet())

        val again = lint(second)
        assertEquals(TaskOutcome.SUCCESS, again.task(":izzyDsLintReportDebug")?.outcome)
        assertTrue(second.readText().contains("id=\"HardcodedText\""))
    }

    @Test
    fun withoutIzzyDsLintNothingChangesAndLintOutIsRefused() {
        val app = fixture("minimal-app", "lint-plain")
        val tasks = build(app, "tasks", "--all").output
        assertFalse(tasks, tasks.contains("izzyDsLintReport"))
        val alone = fail(app, "izzyDsDiagnostics", "-Pizzyds.lintOut=${File(app, "x.xml").absolutePath}")
        assertTrue(alone.output, alone.output.contains("izzyds.lintOut is given without -Pizzyds.lint=true"))
        val relative = fail(app, "izzyDsDiagnostics", "-Pizzyds.lint=true", "-Pizzyds.lintOut=out/x.xml")
        assertTrue(relative.output, relative.output.contains("izzyds.lintOut must be an absolute path"))
    }

    @Test
    fun aLibraryModuleIsWiredTheSameWay() {
        val lib = fixture("minimal-app", "library") {
            it.replace("com.android.application", "com.android.library")
                .replace(Regex("\\n\\s*applicationId = [^\\n]*"), "")
                .replace(Regex("\\n\\s*targetSdk = [^\\n]*"), "")
        }
        val line = diagnosticsLine(build(lib, "izzyDsDiagnostics", "-Pizzyds.lint=true"))
        assertTrue(line, line.startsWith("{\"pseudoLocales\":{\"debug\":true},\"includeAndroidResources\":true,\"lintBaseline\":null,"))
        assertTrue(line, line.contains("\"roborazziPreviewTests\":true"))
    }

    @Test
    fun withoutIzzyDsLintTheBaselineIsKept() {
        val app = fixture("minimal-app", "diagnostics-plain")
        val line = diagnosticsLine(build(app, "izzyDsDiagnostics"))
        assertTrue(line, line.contains("\"lintBaseline\":\"lint-baseline.xml\""))
        assertTrue(line, line.contains("\"lintCheckOnly\":[]"))
    }

    @Test
    fun lintChecksComeFromTheGradleProperty() {
        val app = fixture("minimal-app", "diagnostics-checks")
        val line = diagnosticsLine(build(app, "izzyDsDiagnostics", "-Pizzyds.lint=true", "-Pizzyds.lintChecks=HardcodedText,ComposeM2Api"))
        assertTrue(line, line.contains("\"lintCheckOnly\":[\"HardcodedText\",\"ComposeM2Api\"]"))
        val bad = fail(app, "izzyDsDiagnostics", "-Pizzyds.lint=true", "-Pizzyds.lintChecks=Hardcoded Text")
        assertTrue(bad.output, bad.output.contains("izzyds.lintChecks must be a comma-separated list"))
    }

    @Test
    fun roborazziTasksAndConnectedTestsAreConfigured() {
        val app = fixture("minimal-app", "tasks")
        val out = build(app, "tasks", "--all").output
        assertTrue(out, out.contains("compareRoborazziDebug"))
        assertTrue(out, out.contains("connectedDebugAndroidTest"))
        assertTrue(out, out.contains("izzyDsDiagnostics"))
    }

    @Test
    fun previewTestsUseTheKitTesterOnRobolectricSdk35() {
        val app = fixture("minimal-app", "preview-tests")
        build(app, "generateDebugComposePreviewRobolectricTests")
        val generated = File(app, "build/generated/roborazzi/preview-screenshot/debug").walkTopDown().filter { it.isFile }.toList()
        assertTrue("no generated test", generated.isNotEmpty())
        val text = generated.joinToString("\n") { it.readText() }
        assertTrue(text, text.contains("agency.izzy.ds.kit.IzzyDsPreviewTester"))
        assertTrue(text, text.contains("sdk = [35]"))
        // Roborazzi's default device stays
        assertTrue(text, text.contains("qualifiers = RobolectricDeviceQualifiers.Pixel4a"))
    }

    @Test
    fun testDependenciesResolveForUnitAndInstrumentedTests() {
        val app = fixture("minimal-app", "deps")
        val unit = build(app, "dependencies", "--configuration", "debugUnitTestRuntimeClasspath").output
        for (m in listOf(
            "io.github.takahirom.roborazzi:roborazzi:1.77.0", "io.github.takahirom.roborazzi:roborazzi-compose:1.77.0",
            "io.github.takahirom.roborazzi:roborazzi-compose-preview-scanner-support:1.77.0",
            "io.github.sergio-sastre.ComposablePreviewScanner:android:0.9.3", "org.robolectric:robolectric:4.17", "junit:junit:4.13.2",
            "com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework:4.1.1",
            "androidx.compose.ui:ui-test-junit4 -> 1.12.1",
        )) {
            assertTrue(m, unit.contains(m))
        }
        assertFalse(unit, unit.contains("FAILED"))
        val android = build(app, "dependencies", "--configuration", "debugAndroidTestRuntimeClasspath").output
        for (m in listOf(
            "androidx.compose.ui:ui-test-junit4 -> 1.12.1", "androidx.compose.ui:ui-test-junit4-accessibility -> 1.12.1",
            "androidx.test:runner:1.7.0", "androidx.test.ext:junit:1.3.0",
        )) {
            assertTrue(m, android.contains(m))
        }
        assertFalse(android, android.contains("FAILED"))
        val util = build(app, "dependencies", "--configuration", "androidTestUtil").output
        assertTrue(util, util.contains("androidx.test.services:test-services:1.6.0"))
        val release = build(app, "dependencies", "--configuration", "releaseRuntimeClasspath").output
        assertFalse(release, release.contains("ui-test-manifest"))
        val debug = build(app, "dependencies", "--configuration", "debugRuntimeClasspath").output
        assertTrue(debug, debug.contains("androidx.compose.ui:ui-test-manifest -> 1.12.1"))
    }

    // The rendered stage's properties reach the test JVM, and a new run id always runs the tests again.
    @Test
    fun izzyDsPropertiesReachTheTestJvmAndBindTheRun() {
        val app = fixture("minimal-app", "run-properties")
        val test = ":testDebugUnitTest"
        val out = File(app, "out").absolutePath
        fun run(id: String) = build(
            app, test, "--tests", "agency.izzy.ds.fixture.SeenPropertiesTest", "-Pizzyds.run=$id", "-Pizzyds.out=$out",
            "-Pizzyds.tier=pr", "-Pizzyds.components=Button", "-Pizzyds.brands=izzy", "-Pizzyds.a11y=jvm",
        )
        assertEquals(TaskOutcome.SUCCESS, run("r1").task(test)?.outcome)
        val seen = File(app, "build/izzyds-seen.txt").readLines().associate { it.substringBefore('=') to it.substringAfter('=') }
        assertEquals("r1", seen["izzyds.run"])
        assertEquals(out, seen["izzyds.out"])
        assertEquals("pr", seen["izzyds.tier"])
        assertEquals("Button", seen["izzyds.components"])
        assertEquals("izzy", seen["izzyds.brands"])
        assertEquals("jvm", seen["izzyds.a11y"])
        assertEquals(File(app, "../tokens/izzy-ds-render-matrix.json").canonicalPath, File(seen["izzyds.matrix"]!!).canonicalPath)
        assertEquals(File(app, "src/test/screenshots").canonicalPath, File(seen["izzyds.screenshots"]!!).canonicalPath)

        val again = run("r1").task(test)?.outcome
        assertTrue("$again", again == TaskOutcome.UP_TO_DATE || again == TaskOutcome.SUCCESS)
        assertEquals(TaskOutcome.SUCCESS, run("r2").task(test)?.outcome)
        assertTrue(File(app, "build/izzyds-seen.txt").readText().contains("izzyds.run=r2\n"))

        // without the properties, nothing of them reaches the test
        build(app, test, "--tests", "agency.izzy.ds.fixture.SeenPropertiesTest")
        val plain = File(app, "build/izzyds-seen.txt").readLines().map { it.substringBefore('=') }
        assertEquals(listOf("izzyds.matrix", "izzyds.screenshots"), plain)

        val bad = fail(app, test, "--tests", "agency.izzy.ds.fixture.SeenPropertiesTest", "-Pizzyds.run=../r3")
        assertTrue(bad.output, bad.output.contains("izzyds.run must match"))
    }

    // A release build holds nothing of the gallery; the debug build is the positive control.
    @Test
    fun releaseHoldsNothingOfTheGallery() {
        // without the fixture's lint baseline, which lintVitalRelease would create and then abort on
        val app = fixture("minimal-app", "release-build") { it.replace(Regex("\\n\\s*lint \\{[^}]*\\}"), "") }
        build(app, "assembleRelease", "assembleDebug")
        val apks = File(app, "build/outputs/apk").walkTopDown().filter { it.extension == "apk" }.toList()
        val release = apks.single { it.name.contains("release") }
        val debug = apks.single { it.name.contains("debug") }
        assertFalse("release dex names agency.izzy.ds.kit", dexHolds(release, "Lagency/izzy/ds/kit/"))
        assertTrue("debug dex lacks agency.izzy.ds.kit", dexHolds(debug, "Lagency/izzy/ds/kit/"))

        val merged = File(app, "build/intermediates/merged_manifest")
        val manifests = merged.walkTopDown().filter { it.name == "AndroidManifest.xml" }.map { it.relativeTo(merged).invariantSeparatorsPath to it }.toList()
        val releaseManifest = manifests.single { it.first.startsWith("release/") }.second.readText()
        val debugManifest = manifests.single { it.first.startsWith("debug/") }.second.readText()
        assertFalse(releaseManifest, releaseManifest.contains("izzyds.gallery"))
        assertFalse(releaseManifest, releaseManifest.contains("agency.izzy.ds.kit"))
        assertTrue(debugManifest, debugManifest.contains("izzyds.gallery"))
        assertTrue(debugManifest, debugManifest.contains("agency.izzy.ds.kit.IzzyDsGalleryActivity"))
    }

    private fun dexHolds(apk: File, text: String): Boolean = ZipFile(apk).use { zip ->
        zip.entries().asSequence().filter { it.name.endsWith(".dex") }.any { entry ->
            zip.getInputStream(entry).use { String(it.readBytes(), Charsets.ISO_8859_1).contains(text) }
        }
    }

    @Test
    fun aMissingTokensDirNamesThePropertyAndTheCommand() {
        val app = fixture("minimal-app", "no-tokens") { it.replace("../tokens/kotlin", "../tokens/absent") }
        val out = fail(app, "izzyDsDiagnostics").output
        assertTrue(out, out.contains("izzyDs.tokensDir points at ../tokens/absent, which is not a folder: run izzy-ds build"))
    }

    @Test
    fun aMissingRenderMatrixNamesThePropertyAndTheCommand() {
        val app = fixture("minimal-app", "no-matrix") { it.replace("izzy-ds-render-matrix.json", "absent.json") }
        val out = fail(app, "izzyDsDiagnostics").output
        assertTrue(out, out.contains("izzyDs.renderMatrix points at ../tokens/absent.json, which is not a file: run izzy-ds build"))
    }

    @Test
    fun aMissingPackageDirNamesTheProperty() {
        val app = fixture("minimal-app", "no-package") { it.replace("previewPackages.set", "packageDir.set(layout.projectDirectory.dir(\"../absent\"))\n    previewPackages.set") }
        val out = fail(app, "izzyDsDiagnostics").output
        assertTrue(out, out.contains("izzyDs.packageDir points at ../absent, which is not a folder"))
    }

    @Test
    fun detektV1GetsTheV1RulesJarUnderPackageDir() {
        val app = fixture("detekt-app", "detekt-v1")
        File(app, "../web").mkdirs()
        val out = build(app, "dependencies", "--configuration", "detektPlugins").output + detektPluginFiles(app)
        assertTrue(out, out.contains("web/node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v1.jar"))
    }

    @Test
    fun detektWithoutPackageDirFailsNamingIt() {
        val app = fixture("detekt-app", "detekt-v1-no-package") { it.replace(Regex("\\n\\s*packageDir\\.set\\([^\\n]*"), "") }
        val out = fail(app, "help").output
        assertTrue(out, out.contains("izzyDs.packageDir is not set"))
    }

    @Test
    fun detektV2GetsTheV2RulesJar() {
        val app = fixture("detekt2-app", "detekt-v2")
        val out = build(app, "dependencies", "--configuration", "detektPlugins").output + detektPluginFiles(app)
        assertTrue(out, out.contains("node_modules/izzy-ds/native-dist/android/izzy-ds-detekt-rules-v2.jar"))
    }

    // The dependency report leaves file dependencies out, so an init script prints the configuration's files.
    private fun detektPluginFiles(app: File): String {
        val init = File(app, "../print-detekt-plugins.gradle.kts")
        init.writeText(
            """
            allprojects {
                tasks.register("izzyDsPrintDetektPlugins") {
                    val files = configurations.named("detektPlugins").map { c -> c.incoming.artifactView { lenient(true) }.files.files }
                    doLast { files.get().forEach { println("detektPlugins file: " + it.invariantSeparatorsPath) } }
                }
            }
            """.trimIndent(),
        )
        val out = build(app, "--init-script", init.absolutePath, "izzyDsPrintDetektPlugins").output
        assertNotNull(out)
        return out
    }
}
