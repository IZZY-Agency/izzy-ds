package agency.izzy.ds.gradle

import java.io.File
import org.gradle.testkit.runner.TaskOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The plugin's modes. Ordinary (no izzy-ds run property): only the tokens, the debug gallery and its dependency, the
 * extension, the diagnostics task and the detekt wiring. JVM run mode (`-Pizzyds.run`): Roborazzi, the preview tests,
 * Robolectric and the test dependencies, for the debug unit test only. Emulator run mode
 * (`-Pandroid.testInstrumentationRunnerArguments.izzyds.run`): the androidTest additions, for the debug androidTest only,
 * and ui-test-manifest on the debug app (the activity a Compose rule on ComponentActivity starts).
 */
class IzzyDsModesTest : KitFixtureTest() {
    // The fixture as it would be without the kit: no plugin, no izzyDs { }, no debug gallery (it needs the kit's API).
    private fun pluginFree(case: String): File {
        val app = fixture("minimal-app", case) {
            withoutLintBlock(it).replace(Regex("\\n\\s*id\\(\"agency.izzy.ds.android\"\\)"), "")
                .replace(Regex("\\nizzyDs \\{[^}]*\\}"), "")
        }
        File(app, "src/debug").deleteRecursively()
        return app
    }

    @Test
    fun anOrdinaryBuildBehavesAsWithoutThePlugin() {
        val with = fixture("minimal-app", "ordinary-with") { withoutLintBlock(it) }
        val without = pluginFree("ordinary-without")

        val extra = taskNames(build(with, "tasks", "--all").output) - taskNames(build(without, "tasks", "--all").output)
        assertEquals(setOf("izzyDsDiagnostics"), extra)
        assertEquals(emptySet<String>(), taskNames(build(without, "tasks", "--all").output) - taskNames(build(with, "tasks", "--all").output))

        for (configuration in listOf(
            "debugUnitTestRuntimeClasspath", "releaseUnitTestRuntimeClasspath", "debugAndroidTestRuntimeClasspath",
            "releaseRuntimeClasspath", "debugRuntimeClasspath", "androidTestUtil",
        )) {
            assertEquals(configuration, resolved(without, configuration), resolved(with, configuration))
        }

        // unfiltered: no kit test exists in an ordinary build, so the module's own tests are all that run
        for (app in listOf(with, without)) {
            build(app, "testDebugUnitTest", "testReleaseUnitTest", "assembleDebug", "assembleRelease", "lintDebug")
        }
        fun results(app: File) = File(app, "build/test-results").walkTopDown().filter { it.extension == "xml" }
            .map { it.relativeTo(File(app, "build/test-results")).invariantSeparatorsPath }.toSet()
        assertEquals(results(without), results(with))
        assertTrue(results(with).toString(), results(with).contains("testDebugUnitTest/TEST-$SEEN_TEST.xml"))
        // and the ordinary test JVM sees no izzyds property
        assertEquals(emptyMap<String, String>(), seen(with))
    }

    // P02: the gallery activity's setContent comes from activity-compose, which the kit adds to debugImplementation.
    @Test
    fun aModuleWithoutActivityComposeStillBuildsItsDebugVariant() {
        val app = fixture("minimal-app", "no-activity-compose") {
            it.replace(Regex("\\n\\s*implementation\\(\"androidx.activity:activity-compose:[^\\n]*"), "")
        }
        build(app, "assembleDebug")
        assertFalse(resolved(app, "releaseRuntimeClasspath").any { it.startsWith("androidx.activity:activity-compose:") })
    }

    @Test
    fun jvmRunModeConfiguresTheDebugUnitTestOnly() {
        val app = fixture("minimal-app", "jvm-run") {
            it + """
                // test input: an independent Test task the kit must leave alone (P08)
                tasks.register<Test>("izzyFixtureExtraTest") {
                    testClassesDirs = files()
                    classpath = files()
                }
                tasks.register("izzyFixturePrintExtraTest") {
                    val t = tasks.named<Test>("izzyFixtureExtraTest")
                    doLast {
                        val test = t.get()
                        println("extra-test: " + (test.systemProperties.keys + test.inputs.properties.keys + test.allJvmArgs).filter { "izzyds" in it })
                    }
                }
            """.trimIndent()
        }
        val run = arrayOf("-Pizzyds.run=r1")
        val unit = resolved(app, "debugUnitTestRuntimeClasspath", *run)
        for (m in listOf(
            "io.github.takahirom.roborazzi:roborazzi:1.77.0", "io.github.takahirom.roborazzi:roborazzi-compose:1.77.0",
            "io.github.takahirom.roborazzi:roborazzi-compose-preview-scanner-support:1.77.0",
            "io.github.sergio-sastre.ComposablePreviewScanner:android:0.9.3", "org.robolectric:robolectric:4.17", "junit:junit:4.13.2",
            "com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework:4.1.1",
            "androidx.compose.ui:ui-test-junit4:1.12.1",
        )) {
            assertTrue(m, unit.contains(m))
        }
        // P03: the release unit test and the androidTest keep their classpath in a JVM run
        assertEquals(resolved(app, "releaseUnitTestRuntimeClasspath"), resolved(app, "releaseUnitTestRuntimeClasspath", *run))
        assertEquals(resolved(app, "debugAndroidTestRuntimeClasspath"), resolved(app, "debugAndroidTestRuntimeClasspath", *run))
        assertEquals(resolved(app, "releaseRuntimeClasspath"), resolved(app, "releaseRuntimeClasspath", *run))

        val tasks = taskNames(build(app, "tasks", "--all", *run).output)
        assertTrue(tasks.toString(), tasks.containsAll(listOf("compareRoborazziDebug", "generateDebugComposePreviewRobolectricTests")))
        // C3: preview tests are generated for debug only
        val release = build(app, "generateReleaseComposePreviewRobolectricTests", *run)
        assertEquals(TaskOutcome.SUCCESS, release.task(":generateReleaseComposePreviewRobolectricTests")?.outcome)
        assertEquals(listOf<File>(), File(app, "build/generated/roborazzi/preview-screenshot/release").listFiles()?.toList())

        // P08: an independent Test task gets nothing, the release unit test gets nothing
        val extra = build(app, "izzyFixturePrintExtraTest", *run, "-Pizzyds.out=${File(app, "out").absolutePath}").output
        assertTrue(extra, extra.contains("extra-test: []"))
        build(app, "testReleaseUnitTest", "--tests", SEEN_TEST, *run)
        assertEquals(emptyMap<String, String>(), seen(app))
    }

    @Test
    fun theDebugUnitTestOfAJvmRunGetsTheSixPropertiesAndAlwaysRuns() {
        val app = fixture("minimal-app", "run-properties")
        val test = ":testDebugUnitTest"
        val out = File(app, "out").absolutePath
        fun run(id: String, vararg more: String) = build(
            app, test, "--tests", SEEN_TEST, "-Pizzyds.run=$id", "-Pizzyds.out=$out",
            "-Pizzyds.tier=pr", "-Pizzyds.components=Button", "-Pizzyds.brands=izzy", "-Pizzyds.a11y=jvm", *more,
        )
        // an unrelated izzyds.* property (P08) is not forwarded
        assertEquals(TaskOutcome.SUCCESS, run("r1", "-Pizzyds.lintChecks=HardcodedText").task(test)?.outcome)
        val seen = seen(app)
        assertEquals(
            setOf("izzyds.run", "izzyds.out", "izzyds.tier", "izzyds.components", "izzyds.brands", "izzyds.a11y", "izzyds.matrix", "izzyds.screenshots", "izzyds.previewPackages"),
            seen.keys,
        )
        assertEquals("r1", seen["izzyds.run"])
        assertEquals(out, seen["izzyds.out"])
        assertEquals("pr", seen["izzyds.tier"])
        assertEquals("Button", seen["izzyds.components"])
        assertEquals("izzy", seen["izzyds.brands"])
        assertEquals("jvm", seen["izzyds.a11y"])
        assertEquals(File(app, "../tokens/izzy-ds-render-matrix.json").canonicalPath, File(seen["izzyds.matrix"]!!).canonicalPath)
        assertEquals(File(app, "src/test/screenshots").canonicalPath, File(seen["izzyds.screenshots"]!!).canonicalPath)
        assertEquals("agency.izzy.ds.fixture", seen["izzyds.previewPackages"])

        // P09: the same run again is neither up to date nor taken from the cache
        assertEquals(TaskOutcome.SUCCESS, run("r1", "--build-cache").task(test)?.outcome)
        assertEquals(TaskOutcome.SUCCESS, run("r2").task(test)?.outcome)
        assertEquals("r2", seen(app)["izzyds.run"])

        // without a run, nothing of the kit reaches the test
        build(app, test, "--tests", SEEN_TEST)
        assertEquals(emptyMap<String, String>(), seen(app))
    }

    // P13: the run id is checked when the plugin is applied, whatever task is asked for.
    @Test
    fun aBadRunIdFailsAnyInvocation() {
        val app = fixture("minimal-app", "bad-run-id")
        for (property in listOf("-Pizzyds.run=../r3", "$EMULATOR_RUN=../r3")) {
            val bad = fail(app, "help", property)
            assertTrue(bad.output, bad.output.contains("must match ^[A-Za-z0-9][A-Za-z0-9-]{0,63}$"))
        }
    }

    @Test
    fun emulatorRunModeConfiguresTheDebugAndroidTestOnly() {
        val app = fixture("minimal-app", "emulator-run") {
            it + """
                // test input: prints each androidTest component's runner arguments
                val izzyFixtureArgs = mutableMapOf<String, Provider<Map<String, String>>>()
                androidComponents {
                    onVariants { v -> v.androidTest?.let { izzyFixtureArgs[v.name] = it.instrumentationRunnerArguments } }
                }
                tasks.register("izzyFixturePrintRunnerArgs") {
                    doLast { izzyFixtureArgs.toSortedMap().forEach { (k, v) -> println("runner-args " + k + "=" + v.get().toSortedMap()) } }
                }
            """.trimIndent()
        }
        val run = "$EMULATOR_RUN=e1"
        val android = resolved(app, "debugAndroidTestRuntimeClasspath", run)
        for (m in listOf(
            "androidx.compose.ui:ui-test-junit4:1.12.1", "androidx.compose.ui:ui-test-junit4-accessibility:1.12.1",
            "androidx.test:runner:1.7.0", "androidx.test.ext:junit:1.3.0",
        )) {
            assertTrue(m, android.contains(m))
        }
        // Task 24: ATF at the kit catalog's version, asked for by the kit itself as in a JVM run. Compose's own test library
        // brings one too, whose version the catalog, and so the judge's table of result ids, has no say in.
        val atf = "com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework:4.1.1"
        assertTrue(atf, android.contains(atf))
        val declared = build(app, "dependencies", "--configuration", "androidTestDebugImplementation", run).output
        assertTrue(declared, declared.contains("$atf (n)"))
        assertTrue(resolved(app, "androidTestUtil", run).contains("androidx.test.services:test-services:1.6.0"))
        // Task 20: the debug app declares ComponentActivity (ui-test-manifest) in an emulator run, for a Compose rule on
        // it; it is the only addition the debug unit test sees, and the release app and an ordinary build get nothing
        val manifest = "androidx.compose.ui:ui-test-manifest:1.12.1"
        assertTrue(resolved(app, "debugRuntimeClasspath", run).contains(manifest))
        assertFalse(resolved(app, "debugRuntimeClasspath").contains(manifest))
        assertEquals(resolved(app, "releaseRuntimeClasspath"), resolved(app, "releaseRuntimeClasspath", run))
        val plainUnit = resolved(app, "debugUnitTestRuntimeClasspath")
        assertEquals(plainUnit + manifest, resolved(app, "debugUnitTestRuntimeClasspath", run))

        val withRun = build(app, "izzyFixturePrintRunnerArgs", run).output
        assertTrue(withRun, withRun.contains("runner-args debug={useTestStorageService=true}"))
        val plain = build(app, "izzyFixturePrintRunnerArgs").output
        assertTrue(plain, plain.contains("runner-args debug={}"))
    }

    // C1: the kit never picks the app's Compose version; without a BOM on androidTest, its own message names the line.
    @Test
    fun anEmulatorRunWithoutTheComposeBomOnAndroidTestNamesTheLine() {
        val app = fixture("minimal-app", "emulator-no-bom") {
            it.replace(Regex("\\n\\s*androidTestImplementation\\(platform\\([^\\n]*"), "")
        }
        val out = fail(app, "assembleDebugAndroidTest", "$EMULATOR_RUN=e1").output
        assertTrue(out, out.contains("androidTestImplementation(platform(<the app's Compose BOM>))"))
        assertFalse(out, out.contains("Could not find androidx.compose.ui:ui-test-junit4:."))
    }

    // P04: a module's own Roborazzi set-up is untouched by an ordinary build.
    @Test
    fun aHostRoborazziSetUpIsUntouchedInAnOrdinaryBuild() {
        val app = fixture("minimal-app", "host-roborazzi") {
            it.replace("id(\"agency.izzy.ds.android\")", "id(\"io.github.takahirom.roborazzi\")\n    id(\"agency.izzy.ds.android\")") + """
                // test input: the module's own Roborazzi preview set-up, with the libraries Roborazzi requires for it
                dependencies {
                    testImplementation("io.github.takahirom.roborazzi:roborazzi-compose-preview-scanner-support:1.77.0")
                    testImplementation("io.github.sergio-sastre.ComposablePreviewScanner:android:0.9.3")
                    testImplementation("org.robolectric:robolectric:4.17")
                }
                roborazzi {
                    generateComposePreviewRobolectricTests {
                        enable.set(true)
                        packages.set(listOf("host.previews"))
                    }
                }
                tasks.register("izzyFixturePrintRoborazzi") {
                    val g = roborazzi.generateComposePreviewRobolectricTests
                    doLast { println("roborazzi: " + g.packages.get() + " " + g.testerQualifiedClassName.orNull) }
                }
            """.trimIndent()
        }
        val ordinary = build(app, "izzyFixturePrintRoborazzi").output
        assertTrue(ordinary, ordinary.contains("roborazzi: [host.previews] com.github.takahirom.roborazzi.AndroidComposePreviewTester"))
        val run = build(app, "izzyFixturePrintRoborazzi", "-Pizzyds.run=r1").output
        assertTrue(run, run.contains("roborazzi: [agency.izzy.ds.fixture] agency.izzy.ds.kit.IzzyDsPreviewTester"))
    }

    // The run record: where the module and its build folder are, so the CLI never guesses (also with a remapped folder).
    @Test
    fun aRunWithIzzyDsOutWritesTheModuleRecord() {
        val app = fixture("minimal-app", "run-record") { it + "\nlayout.buildDirectory.set(file(\"../moved-build\"))\n" }
        val root = app.parentFile
        val moduleDir = File(root, "app-src")
        check(app.renameTo(moduleDir))
        val project = File(root, "proj").apply { File(this, "feature").mkdirs() }
        File(moduleDir, "gradle.properties").renameTo(File(project, "gradle.properties"))
        val settings = File(moduleDir, "settings.gradle.kts")
        File(project, "settings.gradle.kts").writeText(
            settings.readText() + "\ninclude(\":feature:app\")\nproject(\":feature:app\").projectDir = file(\"../app-src\")\n",
        )
        settings.delete()
        val out = File(root, "out")
        val test = ":feature:app:testDebugUnitTest"
        val args = arrayOf(test, "--tests", SEEN_TEST, "-Pizzyds.run=r1", "-Pizzyds.out=${out.absolutePath}", "--configuration-cache")
        build(project, *args)
        val record = File(out, "r1/module.json")
        val expected = "{\"version\":1,\"run\":\"r1\",\"module\":\":feature:app\",\"projectDir\":${toJson(moduleDir.canonicalPath)}," +
            "\"buildDir\":${toJson(File(root, "moved-build").canonicalPath)}}"
        assertEquals(expected, record.readText().trim())
        record.delete()
        val again = build(project, *args)
        assertTrue(again.output, again.output.contains("Reusing configuration cache."))
        assertEquals(expected, record.readText().trim())

        // the emulator run writes it before its tests too; without izzyds.out nothing is written
        val dry = build(project, ":feature:app:connectedDebugAndroidTest", "--dry-run", "$EMULATOR_RUN=e1", "-Pizzyds.out=${out.absolutePath}").output
        // the dry run lists the tasks in execution order
        val order = dry.lines().filter { it.endsWith(" SKIPPED") }.map { it.removeSuffix(" SKIPPED") }
        assertTrue(dry, ":feature:app:izzyDsRunRecord" in order && ":feature:app:connectedDebugAndroidTest" in order)
        assertTrue(dry, order.indexOf(":feature:app:izzyDsRunRecord") < order.indexOf(":feature:app:connectedDebugAndroidTest"))
        val without = build(project, test, "--tests", SEEN_TEST, "-Pizzyds.run=r2")
        assertNull(without.output, without.task(":feature:app:izzyDsRunRecord"))
        assertFalse(File(out, "r2/module.json").exists())
    }
}
