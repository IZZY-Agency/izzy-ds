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
        val named = "-Pizzyds.record=:feature:app:izzyDsRunRecordDebugUnitTest"
        val args = arrayOf(test, "--tests", SEEN_TEST, "-Pizzyds.run=r1", "-Pizzyds.out=${out.absolutePath}", named, "--configuration-cache")
        build(project, *args)
        val record = File(out, "r1/module.json")
        val expected = "{\"version\":1,\"run\":\"r1\",\"module\":\":feature:app\",\"projectDir\":${toJson(moduleDir.canonicalPath)}," +
            "\"buildDir\":${toJson(File(root, "moved-build").canonicalPath)},${atf("4.1.1", "project :feature:app")}}"
        assertEquals(expected, record.readText().trim())
        record.delete()
        val again = build(project, *args)
        assertTrue(again.output, again.output.contains("Reusing configuration cache."))
        assertEquals(expected, record.readText().trim())

        // the emulator run writes it before its tests too; without izzyds.out nothing is written
        val dry = build(
            project, ":feature:app:connectedDebugAndroidTest", "--dry-run", "$EMULATOR_RUN=e1", "-Pizzyds.out=${out.absolutePath}",
            "-Pizzyds.record=:feature:app:izzyDsRunRecordDebugAndroidTest",
        ).output
        // the dry run lists the tasks in execution order
        val order = dry.lines().filter { it.endsWith(" SKIPPED") }.map { it.removeSuffix(" SKIPPED") }
        assertTrue(dry, ":feature:app:izzyDsRunRecordDebugAndroidTest" in order && ":feature:app:connectedDebugAndroidTest" in order)
        assertTrue(dry, order.indexOf(":feature:app:izzyDsRunRecordDebugAndroidTest") < order.indexOf(":feature:app:connectedDebugAndroidTest"))
        val without = build(project, test, "--tests", SEEN_TEST, "-Pizzyds.run=r2", named)
        assertNull(without.output, without.task(":feature:app:izzyDsRunRecordDebugUnitTest"))
        assertFalse(File(out, "r2/module.json").exists())
        // a name of no task of this module (another module's, a variant it has not) leaves no record at all
        for ((id, wrong) in listOf("r3" to ":app:izzyDsRunRecordDebugUnitTest", "r4" to ":feature:app:izzyDsRunRecordPaidDebugUnitTest")) {
            val run = build(project, test, "--tests", SEEN_TEST, "-Pizzyds.run=$id", "-Pizzyds.out=${out.absolutePath}", "-Pizzyds.record=$wrong")
            assertEquals(wrong, emptyList<String>(), run.tasks.map { it.path }.filter { "RunRecord" in it })
            assertFalse(wrong, File(out, "$id/module.json").exists())
        }
    }

    // Issue #178: Gradle takes the highest ATF anything asks for, and the judge reads ATF's results by one version's table.
    @Test
    fun theRunRecordSaysWhichAtfTheRunResolvedAndWhoAskedForIt() {
        val app = fixture("minimal-app", "atf-version") {
            it + """

                // test input: who brings an ATF of another version, by -PfixtureAtf
                dependencies {
                    when (providers.gradleProperty("fixtureAtf").orNull) {
                        "library" -> { testImplementation("test.input:atf-user:1.0"); androidTestImplementation("test.input:atf-user:1.0") }
                        "project" -> { testImplementation("$ATF:$OTHER_ATF"); androidTestImplementation("$ATF:$OTHER_ATF") }
                        "project, the table's" -> { testImplementation("$ATF:4.1.1"); androidTestImplementation("$ATF:4.1.1") }
                        "a project with a space in its name" -> testImplementation(project(":my lib"))
                    }
                }
                configurations.matching { it.name.endsWith("DebugUnitTestRuntimeClasspath", ignoreCase = true) }.configureEach {
                    when (providers.gradleProperty("fixtureAtf").orNull) {
                        "forced" -> resolutionStrategy.force("$ATF:$OTHER_ATF")
                        "none" -> exclude(mapOf("group" to "${ATF.substringBefore(':')}"))
                    }
                }
            """.trimIndent()
        }
        otherAtf(app)
        // test input: a project Gradle takes although its name holds a space, which the judge's reader therefore takes too
        File(app, "settings.gradle.kts").appendText("\ninclude(\":my lib\")\n")
        File(app, "my lib").mkdirs()
        File(app, "my lib/build.gradle.kts").writeText("plugins { `java-library` }\ndependencies { runtimeOnly(\"$ATF:$OTHER_ATF\") }\n")
        val out = File(app, "../out").canonicalFile
        fun record(task: String, atf: String?, vararg run: String): String {
            build(app, task, *run, "-Pizzyds.out=${out.path}", "-Pizzyds.record=$task", *(if (atf == null) arrayOf() else arrayOf("-PfixtureAtf=$atf")))
            return File(out, "a1/module.json").readText().trim().substringAfter(",\"buildDir\":").substringAfter(",").removeSuffix("}")
        }
        val jvm = "-Pizzyds.run=a1"
        // a run whose tests run with the newer one, not only the record's task: a test of the app says where an ATF class it
        // loads comes from, which is the artifact of the version the record names
        File(app, "src/test/kotlin/agency/izzy/ds/fixture/AtfOriginTest.kt").writeText(
            """
            package agency.izzy.ds.fixture

            import org.junit.Assert.assertTrue
            import org.junit.Test

            // test input: written into the fixture by IzzyDsModesTest
            class AtfOriginTest {
                @Test
                fun atfIsLoadedFromTheLabelledArtifact() {
                    val loaded = Class.forName("$ATF_CLASS", false, javaClass.classLoader)
                    val origin = loaded.protectionDomain!!.codeSource.location.path
                    java.io.File("atf-origin.txt").writeText(origin)
                    assertTrue(origin, "${ATF.substringAfter(':')}-$OTHER_ATF" in origin)
                }
            }
            """.trimIndent(),
        )
        build(
            app, ":testDebugUnitTest", "--tests", SEEN_TEST, "--tests", "agency.izzy.ds.fixture.AtfOriginTest", jvm,
            "-Pizzyds.out=${out.path}", "-PfixtureAtf=library", "-Pizzyds.record=:izzyDsRunRecordDebugUnitTest",
        )
        assertTrue(File(out, "a1/module.json").readText(), File(out, "a1/module.json").readText().trim().endsWith(",${atf(OTHER_ATF, "test.input:atf-user:1.0")}}"))
        println("izzy-ds ATF loaded from " + File(app, "atf-origin.txt").readText())

        val unit = ":izzyDsRunRecordDebugUnitTest"
        assertEquals(atf("4.1.1", "project :"), record(unit, null, jvm))
        // the way out the judge's message offers: the project asks for the table's version, and that is what runs
        assertEquals(atf(OTHER_ATF, "project :"), record(unit, "project", jvm))
        assertEquals(atf("4.1.1", "project :"), record(unit, "project, the table's", jvm))
        assertEquals(atf(OTHER_ATF, "project :my lib"), record(unit, "a project with a space in its name", jvm))
        assertEquals(atf(OTHER_ATF), record(unit, "forced", jvm))
        // where nobody asks by the number, the judge's message gives this command: it must name what set the version
        fun insight(configuration: String, vararg run: String) = build(
            app, ":dependencyInsight", "--configuration", configuration, "--dependency", "accessibility-test-framework",
            "-PfixtureAtf=forced", *run,
        ).output.also { println("izzy-ds dependencyInsight $configuration ${run.joinToString(" ")}\n$it") }
        val why = insight("debugUnitTestRuntimeClasspath", "-Pizzyds.run=why")
        assertTrue(why, "$ATF:$OTHER_ATF (forced)" in why || ("$ATF:$OTHER_ATF" in why && "Forced" in why))
        // the kit adds its ATF in a run only, so without the run property the command finds nothing
        val plain = insight("debugUnitTestRuntimeClasspath")
        assertFalse(plain, "$ATF:" in plain)
        val onDevice = insight("debugAndroidTestRuntimeClasspath", "$EMULATOR_RUN=why", "-Pizzyds.run=why")
        assertTrue(onDevice, "$ATF:4.1.1" in onDevice)
        assertEquals(atf(null), record(unit, "none", jvm))

        // the emulator run passes both run properties, and its record is of the androidTest's own classpath
        val device = ":izzyDsRunRecordDebugAndroidTest"
        val compose = "androidx.compose.ui:ui-test-junit4-accessibility-android:1.12.1"
        assertEquals(atf("4.1.1", compose, "project :"), record(device, "none", jvm, "$EMULATOR_RUN=a1"))
        assertEquals(atf(OTHER_ATF, "test.input:atf-user:1.0"), record(device, "library", jvm, "$EMULATOR_RUN=a1"))
    }

    @Test
    fun theRunRecordOfAProjectWithFlavoursIsOfTheVariantThatRuns() {
        val app = fixture("minimal-app", "atf-flavours") {
            it + """

                // test input: two flavours, of which one brings another ATF
                android {
                    flavorDimensions += "tier"
                    productFlavors { create("free") { dimension = "tier" }; create("paid") { dimension = "tier" } }
                }
                dependencies {
                    "testPaidImplementation"("test.input:atf-user:1.0")
                    "androidTestPaidImplementation"("test.input:atf-user:1.0")
                }
            """.trimIndent()
        }
        otherAtf(app)
        val out = File(app, "../out").canonicalFile
        val other = atf(OTHER_ATF, "test.input:atf-user:1.0")
        fun record() = File(out, "f1/module.json").readText().trim()
        for ((variant, expected) in listOf("Free" to atf("4.1.1", "project :"), "Paid" to other)) {
            val run = build(
                app, ":test${variant}DebugUnitTest", "--tests", SEEN_TEST, "-Pizzyds.run=f1", "-Pizzyds.out=${out.path}",
                "-Pizzyds.record=:izzyDsRunRecord${variant}DebugUnitTest",
            )
            assertEquals(listOf(":izzyDsRunRecord${variant}DebugUnitTest"), run.tasks.map { it.path }.filter { "RunRecord" in it })
            assertTrue(record(), record().endsWith(",$expected}"))
        }
        // as the adapter asks for each engine: the variant's own record, before its tests
        for ((task, record) in listOf(":compareRoborazziFreeDebug" to ":izzyDsRunRecordFreeDebugUnitTest", ":connectedPaidDebugAndroidTest" to ":izzyDsRunRecordPaidDebugAndroidTest")) {
            val dry = build(app, task, "--dry-run", "-Pizzyds.run=f1", "$EMULATOR_RUN=f1", "-Pizzyds.out=${out.path}", "-Pizzyds.record=$record").output
            val order = dry.lines().filter { it.endsWith(" SKIPPED") }.map { it.removeSuffix(" SKIPPED") }
            assertEquals(dry, listOf(record), order.filter { "RunRecord" in it })
            assertTrue(dry, order.indexOf(record) < order.indexOf(if ("compare" in task) ":testFreeDebugUnitTest" else task))
        }
        val paid = ":izzyDsRunRecordPaidDebugAndroidTest"
        build(app, paid, "-Pizzyds.run=f1", "$EMULATOR_RUN=f1", "-Pizzyds.out=${out.path}", "-Pizzyds.record=$paid")
        assertTrue(record(), record().endsWith(",$other}"))
        // another variant's tests in the same invocation, after the named one's: the record stays the named variant's. A run
        // of its own, so that no earlier task's record is read for it
        val named = ":izzyDsRunRecordPaidDebugUnitTest"
        val both = build(
            app, ":testPaidDebugUnitTest", "--tests", SEEN_TEST, ":testFreeDebugUnitTest", "--tests", SEEN_TEST,
            "-Pizzyds.run=f2", "-Pizzyds.out=${out.path}", "-Pizzyds.record=$named",
        )
        assertEquals(listOf(named), both.tasks.map { it.path }.filter { "RunRecord" in it })
        val kept = File(out, "f2/module.json").readText().trim()
        assertTrue(kept, kept.endsWith(",$other}"))
    }

    // Every record task writes the one <out>/<run>/module.json, and a project's convention can run the other engine's tests
    // in an invocation: only the task the invocation names may exist, so the other engine's ATF is never written over it.
    @Test
    fun theRunRecordStaysItsEnginesWhenTheInvocationRunsTheOtherEnginesTests() {
        val app = fixture("minimal-app", "atf-two-engines") {
            it + """

                // test input: the androidTest gets another ATF than the unit test, and a convention runs the unit tests after
                // the connected ones
                dependencies { androidTestImplementation("test.input:atf-user:1.0") }
                tasks.matching { it.name == "connectedDebugAndroidTest" }.configureEach { finalizedBy("testDebugUnitTest") }
            """.trimIndent()
        }
        otherAtf(app)
        val out = File(app, "../out").canonicalFile
        fun record() = File(out, "o1/module.json").readText().trim()
        fun order(dry: String) = dry.lines().filter { it.endsWith(" SKIPPED") }.map { it.removeSuffix(" SKIPPED") }
        val device = ":izzyDsRunRecordDebugAndroidTest"
        val connected = arrayOf("-Pizzyds.run=o1", "$EMULATOR_RUN=o1", "-Pizzyds.out=${out.path}", "-Pizzyds.record=$device")
        // no emulator here: the record's task and then the unit tests, the order the connected invocation below has them
        build(app, device, ":testDebugUnitTest", "--tests", SEEN_TEST, *connected)
        assertTrue(record(), record().endsWith(",${atf(OTHER_ATF, "test.input:atf-user:1.0")}}"))
        val dry = build(app, ":connectedDebugAndroidTest", "--dry-run", *connected).output
        assertTrue(dry, order(dry).indexOf(device) < order(dry).indexOf(":testDebugUnitTest"))
        assertEquals(dry, listOf(device), order(dry).filter { "RunRecord" in it })
        // and a JVM run whose invocation runs the connected tests too: only the unit test's record exists
        val unit = ":izzyDsRunRecordDebugUnitTest"
        val jvm = build(
            app, ":testDebugUnitTest", ":connectedDebugAndroidTest", "--dry-run",
            "-Pizzyds.run=o1", "-Pizzyds.out=${out.path}", "-Pizzyds.record=$unit",
        ).output
        assertEquals(jvm, listOf(unit), order(jvm).filter { "RunRecord" in it })
    }

    /** The record's `atf` member. */
    private fun atf(version: String?, vararg requestedBy: String) =
        "\"atf\":{\"version\":${toJson(version)},\"requestedBy\":${toJson(requestedBy.toList())}}"

    /**
     * Test input: a Maven repository beside [app] with the kit catalog's own ATF under the label [OTHER_ATF], and a library
     * that asks for it. No ATF newer than 4.1.1 exists (README.md of the fixtures), so only the label is not real. The
     * repository alone is asked for these two, so nothing is looked for in the network.
     */
    private fun otherAtf(app: File) {
        val settings = File(app, "settings.gradle.kts")
        val management = "dependencyResolutionManagement {\n    repositories {\n"
        check(management in settings.readText())
        settings.writeText(settings.readText().replace(management, management + """
            |        exclusiveContent {
            |            forRepository { maven(url = uri("../atf-repository")) }
            |            filter { includeGroup("test.input"); includeVersion("${ATF.replace(":", "\", \"")}", "$OTHER_ATF") }
            |        }
            |""".trimMargin()))
        File(app, "build.gradle.kts").appendText("\n" + """
            // test input: the real ATF's file, for the repository of the test
            tasks.register<Copy>("izzyFixtureAtf") {
                from(configurations.detachedConfiguration(dependencies.create("$ATF:4.1.1@aar")).apply { isTransitive = false })
                into(layout.projectDirectory.dir("../atf-file"))
            }
        """.trimIndent())
        build(app, ":izzyFixtureAtf")
        fun module(coordinates: String, packaging: String, vararg dependencies: String): File {
            fun tags(c: String) = c.split(":").let { (g, m, v) -> "<groupId>$g</groupId><artifactId>$m</artifactId><version>$v</version>" }
            val (group, name, version) = coordinates.split(":")
            val dir = File(app, "../atf-repository/${group.replace('.', '/')}/$name/$version").also { it.mkdirs() }
            File(dir, "$name-$version.pom").writeText(
                "<project xmlns=\"http://maven.apache.org/POM/4.0.0\"><modelVersion>4.0.0</modelVersion>${tags(coordinates)}<packaging>$packaging</packaging>" +
                    "<dependencies>${dependencies.joinToString("") { "<dependency>${tags(it)}<scope>runtime</scope></dependency>" }}</dependencies></project>",
            )
            return File(dir, "$name-$version.$packaging")
        }
        File(app, "../atf-file/${ATF.substringAfter(':')}-4.1.1.aar").copyTo(module("$ATF:$OTHER_ATF", "aar", *ATF_DEPENDENCIES))
        module("test.input:atf-user:1.0", "pom", "$ATF:$OTHER_ATF")
    }

    private companion object {
        const val ATF = "com.google.android.apps.common.testing.accessibility.framework:accessibility-test-framework"
        const val OTHER_ATF = "4.1.2-test-input"
        const val ATF_CLASS = "com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckPreset"

        /** What the POM of ATF 4.1.1 depends on, as it says it. */
        val ATF_DEPENDENCIES = arrayOf(
            "androidx.core:core:1.8.0", "androidx.test.services:storage:1.4.1", "androidx.test.espresso:espresso-core:3.4.0",
            "androidx.test:runner:1.4.0", "androidx.test:rules:1.4.0", "com.google.android.material:material:1.2.0-rc01",
            "com.google.errorprone:error_prone_annotations:2.14.0", "com.google.guava:guava:31.0.1-android",
            "com.google.protobuf:protobuf-javalite:3.19.1", "org.checkerframework:checker-qual:3.22.1", "org.hamcrest:hamcrest-core:1.3",
            "org.hamcrest:hamcrest-library:1.3", "org.jsoup:jsoup:1.15.1",
        )
    }
}
