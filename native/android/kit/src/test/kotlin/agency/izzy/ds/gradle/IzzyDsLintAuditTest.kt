package agency.izzy.ds.gradle

import java.io.File
import org.gradle.testkit.runner.TaskOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Lint audit mode (`-Pizzyds.lint=true`): the exported report is this invocation's or the build fails (P06, P10,
 * P11), the requested ids are really checked (P12), compose-lint-checks only with `izzyds.composeLints` (C2), and the
 * record beside the report says what the kit applied. The audit checks the app's project dependencies too, and the
 * record names their folders; a team's own Lint run keeps its scope.
 */
class IzzyDsLintAuditTest : KitFixtureTest() {
    private fun audit(app: File, out: File, vararg more: String) =
        arrayOf(":lintDebug", "-Pizzyds.lint=true", "-Pizzyds.lintChecks=HardcodedText", "-Pizzyds.lintOut=${out.absolutePath}", *more)

    private fun ids(report: File) = Regex("<issue\\s+id=\"([^\"]+)\"").findAll(report.readText()).map { it.groupValues[1] }.toSet()

    private fun record(out: File) = File(out.path + ".run.json")

    @Test
    fun theExportIsThisInvocationsReportWithItsRecord() {
        val app = fixture("minimal-app", "audit-export")
        val out = File(app, "../not-yet/run-1/lint.xml") // its folder does not exist yet: the export makes it
        val first = build(app, *audit(app, out))
        assertEquals(TaskOutcome.SUCCESS, first.task(":izzyDsLintReportDebug")?.outcome)
        assertEquals(setOf("HardcodedText"), ids(out))
        val layout = File(app, "src/main/res/layout/izzy_fixture_greeting.xml")
        // absolute file paths (lint.absolutePaths), so the reader needs no analysis base
        assertTrue(out.readText(), out.readText().contains("file=\"${layout.canonicalPath}\"") || out.readText().contains("file=\"${layout.absolutePath}\""))
        assertEquals(
            "{\"version\":2,\"module\":\":\",\"variant\":\"debug\",\"checks\":[\"HardcodedText\"],\"composeLints\":false,\"projectDir\":\".\",\"dependencyDirs\":[]}",
            record(out).readText().trim(),
        )

    }

    // Ruling 3: a library module the app depends on, directly or through another, is checked and named in the record by
    // its folder (not its path); a module the app does not depend on is not. Without the audit, Lint keeps its scope.
    @Test
    fun theAuditChecksTheAppsLibraryModulesAndRecordsTheirFolders() {
        val app = fixture("minimal-app", "audit-dependencies") {
            withoutLintBlock(it).replace(
                "dependencies {",
                """
                android {
                    lint {
                        // test input: a team's own Lint setup, whose report the audit must leave as it is
                        checkOnly += "HardcodedText"
                        abortOnError = false
                        xmlOutput = file("team-lint.xml")
                    }
                }

                dependencies {
                    implementation(project(":feature:home"))
                """.trimIndent(),
            )
        }
        File(app, "settings.gradle.kts").appendText(
            """

            // test input: two library modules the app depends on (one through the other, at a folder of its own) and one it does not
            include(":feature:home", ":core-ui", ":feature:unused")
            project(":core-ui").projectDir = file("modules/core-ui")
            """.trimIndent() + "\n",
        )
        fun library(dir: String, namespace: String, text: String, deps: String = "") {
            File(app, "$dir/build.gradle.kts").apply { parentFile.mkdirs() }.writeText(
                """
                // test input
                plugins {
                    id("com.android.library")
                }

                android {
                    namespace = "$namespace"
                    compileSdk = $COMPILE_SDK
                    defaultConfig {
                        minSdk = 26
                    }
                }

                dependencies {
                    $deps
                }
                """.trimIndent() + "\n",
            )
            File(app, "$dir/src/main/res/layout/${namespace.substringAfterLast('.')}_legacy.xml").apply { parentFile.mkdirs() }.writeText(
                """
                <?xml version="1.0" encoding="utf-8"?>
                <!-- test input: a hardcoded text -->
                <TextView xmlns:android="http://schemas.android.com/apk/res/android"
                    android:layout_width="wrap_content"
                    android:layout_height="wrap_content"
                    android:text="$text" />
                """.trimIndent() + "\n",
            )
        }
        library("feature/home", "agency.izzy.ds.fixture.home", "Welcome home", "implementation(project(\":core-ui\"))")
        library("modules/core-ui", "agency.izzy.ds.fixture.coreui", "Core text")
        library("feature/unused", "agency.izzy.ds.fixture.unused", "Unused text")

        val out = File(app, "../dependencies/lint.xml")
        build(app, *audit(app, out))
        val files = Regex("file=\"([^\"]+)\"").findAll(out.readText()).map { File(it.groupValues[1]).canonicalPath }.toSet()
        val home = File(app, "feature/home/src/main/res/layout/home_legacy.xml").canonicalPath
        val core = File(app, "modules/core-ui/src/main/res/layout/coreui_legacy.xml").canonicalPath
        val unused = File(app, "feature/unused/src/main/res/layout/unused_legacy.xml").canonicalPath
        assertTrue(files.toString(), home in files && core in files)
        assertFalse(files.toString(), unused in files)
        assertEquals(setOf("HardcodedText"), ids(out))
        assertEquals(
            "{\"version\":2,\"module\":\":\",\"variant\":\"debug\",\"checks\":[\"HardcodedText\"],\"composeLints\":false," +
                "\"projectDir\":\".\",\"dependencyDirs\":[\"feature/home\",\"modules/core-ui\"]}",
            record(out).readText().trim(),
        )

        // the team's own run: the same module, its own scope
        build(app, ":lintDebug")
        val team = File(app, "team-lint.xml").readText()
        assertTrue(team, team.contains("HardcodedText"))
        assertFalse(team, team.contains("home_legacy.xml") || team.contains("coreui_legacy.xml"))
    }

    // K08: an audit's report is produced by this invocation, warm or not, from neither an up-to-date check nor the
    // build cache; outside an audit the module's Lint report task is as Gradle and AGP leave it.
    @Test
    fun aWarmAuditProducesItsReportAgain() {
        val app = fixture("minimal-app", "audit-warm") { withoutLintBlock(it) }
        val out = File(app, "../warm/lint.xml")
        val args = audit(app, out, "--build-cache", "--configuration-cache")
        build(app, *args)
        val again = build(app, *args)
        assertTrue(again.output, again.output.contains("Reusing configuration cache."))
        assertEquals(TaskOutcome.SUCCESS, again.task(":lintReportDebug")?.outcome)
        assertEquals(TaskOutcome.SUCCESS, again.task(":izzyDsLintReportDebug")?.outcome)
        assertEquals(setOf("HardcodedText"), ids(out))
        assertTrue(record(out).isFile)

        build(app, ":lintDebug")
        assertEquals(TaskOutcome.UP_TO_DATE, build(app, ":lintDebug").task(":lintReportDebug")?.outcome)
    }

    // K03: an audit that fails in Lint leaves no export of an earlier one at its destination.
    @Test
    fun aFailedLintLeavesNoEarlierExportBehind() {
        val app = fixture("minimal-app", "audit-failed") {
            it + "\n// test input: the named task fails on request\nproviders.gradleProperty(\"izzyFixtureFail\").orNull?.let { failing ->\n" +
                "    tasks.matching { it.name == failing }.configureEach { doFirst { throw GradleException(\"test input: \$name fails\") } }\n}\n"
        }
        val out = File(app, "../failed/lint.xml")
        for (failing in listOf("lintReportDebug", "lintAnalyzeDebug", "compileDebugKotlin")) {
            build(app, *audit(app, out))
            assertTrue(out.isFile && record(out).isFile)
            val result = fail(app, *audit(app, out, "-PizzyFixtureFail=$failing"))
            assertTrue(result.output, result.output.contains("test input: $failing fails"))
            assertFalse("the report of the audit before $failing failed", out.exists())
            assertFalse("the record of the audit before $failing failed", record(out).exists())
        }

        // a destination that can't be removed stops the build before Lint runs
        val blocked = File(app, "../blocked/lint.xml")
        File(blocked, "kept").apply { parentFile.mkdirs() }.writeText("test input: lintOut is a folder that is not empty\n")
        val refused = fail(app, *audit(app, blocked))
        assertEquals(TaskOutcome.FAILED, refused.task(":izzyDsLintCleanDebug")?.outcome)
        assertTrue(refused.output, refused.output.contains("izzy-ds could not remove an earlier Lint export"))
        assertEquals(null, refused.task(":lintReportDebug"))
    }

    // K08: the export's signal is set by the report task itself, so no run of a series fails. It takes minutes: it runs
    // only with -Pizzyds.kitTest.keep=true.
    @Test
    fun twentyConsecutiveAuditsExport() {
        assumeTrue("runs only with -Pizzyds.kitTest.keep=true", System.getProperty("izzyds.kitTest.keep") == "true")
        val app = fixture("minimal-app", "audit-twenty")
        val out = File(app, "../twenty/lint.xml")
        val started = System.nanoTime()
        repeat(20) { n ->
            val result = build(app, *audit(app, out, "--configuration-cache"))
            assertEquals("audit ${n + 1}", TaskOutcome.SUCCESS, result.task(":izzyDsLintReportDebug")?.outcome)
            assertEquals("audit ${n + 1}", setOf("HardcodedText"), ids(out))
            assertTrue("audit ${n + 1}", record(out).isFile)
        }
        println("TWENTY-AUDITS ${(System.nanoTime() - started) / 1_000_000} ms")
    }

    // P06: with warm outputs, a producer excluded with -x or disabled must not let an older report through.
    @Test
    fun anExcludedOrDisabledReportTaskFailsTheExport() {
        val app = fixture("minimal-app", "audit-stale") {
            it + "\n// test input: the Lint report task switched off on request\nif (providers.gradleProperty(\"izzyFixtureNoReport\").isPresent) {\n" +
                "    tasks.matching { it.name == \"lintReportDebug\" }.configureEach { enabled = false }\n}\n"
        }
        build(app, *audit(app, File(app, "../warm/lint.xml")))
        val layout = File(app, "src/main/res/layout/izzy_fixture_greeting.xml")
        layout.writeText(layout.readText().replace("Hello", "Hello again"))

        val excluded = File(app, "../excluded/lint.xml")
        val x = fail(app, *audit(app, excluded, "-x", "lintReportDebug"))
        assertTrue(x.output, x.output.contains("izzy-ds exports only a Lint report this invocation produced"))
        assertFalse(excluded.exists())
        assertFalse(record(excluded).exists())

        val disabled = File(app, "../disabled/lint.xml")
        val off = fail(app, *audit(app, disabled, "-PizzyFixtureNoReport"))
        assertTrue(off.output, off.output.contains("izzy-ds exports only a Lint report this invocation produced"))
        assertFalse(disabled.exists())
    }

    // P10: one lintOut serves one module and one variant.
    @Test
    fun twoExportsToOneDestinationFail() {
        val app = fixture("minimal-app", "audit-two")
        val out = File(app, "../two/lint.xml")
        val both = fail(app, *audit(app, out, ":lintRelease"))
        assertTrue(both.output, both.output.contains("izzyds.lintOut serves one module and one variant"))
    }

    // P11: the report's own file, under any spelling, is refused and left in place.
    @Test
    fun theReportsOwnFileIsRefusedAsLintOut() {
        val app = fixture("minimal-app", "audit-same") { withoutLintBlock(it) }
        build(app, ":lintDebug")
        val own = File(app, "build/reports/lint-results-debug.xml")
        assertTrue(own.exists())
        for (spelling in listOf(own, File(app, "build/./reports/../reports/lint-results-debug.xml"))) {
            val same = fail(app, *audit(app, spelling))
            assertTrue(same.output, same.output.contains("izzyds.lintOut is the Lint report's own file"))
            assertTrue(own.exists())
        }
    }

    // P12: the module's settings can't turn the requested check or the XML report off in an audit.
    @Test
    fun hostSettingsCannotSilenceARequestedId() {
        val app = fixture("minimal-app", "audit-host-off") {
            it.replace("baseline = file(\"lint-baseline.xml\")", "baseline = file(\"lint-baseline.xml\")\n        xmlReport = false\n        disable += \"HardcodedText\"\n        ignoreWarnings = true")
        }
        val out = File(app, "../host-off/lint.xml")
        build(app, *audit(app, out))
        assertEquals(setOf("HardcodedText"), ids(out))

        val severity = fixture("minimal-app", "audit-host-ignore") {
            it.replace("baseline = file(\"lint-baseline.xml\")", "baseline = file(\"lint-baseline.xml\")\n        ignore += \"HardcodedText\"")
        }
        val out2 = File(severity, "../host-ignore/lint.xml")
        build(severity, *audit(severity, out2))
        assertEquals(setOf("HardcodedText"), ids(out2))

        // a lint.xml can't be overridden for one invocation: the build names it
        val xml = fixture("minimal-app", "audit-lint-xml")
        File(xml, "lint.xml").writeText("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!-- test input -->\n<lint>\n    <issue id=\"HardcodedText\" severity=\"ignore\" />\n</lint>\n")
        val named = fail(xml, *audit(xml, File(xml, "../lint-xml/lint.xml")))
        assertTrue(named.output, named.output.contains("lint.xml silences HardcodedText"))

        // outside an audit the module's settings stand
        val plain = build(app, "izzyDsDiagnostics")
        assertTrue(plain.output, diagnosticsLine(plain).contains("\"lintCheckOnly\":[]"))
    }

    // C2: compose-lint-checks reaches Lint only with izzyds.composeLints=true in an audit.
    @Test
    fun composeLintsAreOnLintsClasspathOnlyWhenAsked() {
        val app = fixture("minimal-app", "audit-compose")
        File(app, "src/main/kotlin/agency/izzy/ds/fixture/Greeting.kt").apply { parentFile.mkdirs() }.writeText(
            """
            // test input: a public composable that emits UI and takes no modifier (ComposeModifierMissing)
            package agency.izzy.ds.fixture

            import androidx.compose.foundation.layout.Box
            import androidx.compose.runtime.Composable

            @Composable
            fun Greeting() {
                Box { }
            }
            """.trimIndent() + "\n",
        )
        val checks = "-Pizzyds.lintChecks=HardcodedText,ComposeModifierMissing"
        val with = File(app, "../compose-on/lint.xml")
        build(app, ":lintDebug", "-Pizzyds.lint=true", checks, "-Pizzyds.lintOut=${with.absolutePath}", "-Pizzyds.composeLints=true")
        assertTrue(ids(with).toString(), ids(with).contains("ComposeModifierMissing"))
        assertEquals(
            "{\"version\":2,\"module\":\":\",\"variant\":\"debug\",\"checks\":[\"HardcodedText\",\"ComposeModifierMissing\"],\"composeLints\":true,\"projectDir\":\".\",\"dependencyDirs\":[]}",
            record(with).readText().trim(),
        )
        val without = File(app, "../compose-off/lint.xml")
        build(app, ":lintDebug", "-Pizzyds.lint=true", checks, "-Pizzyds.lintOut=${without.absolutePath}")
        assertFalse(ids(without).toString(), ids(without).contains("ComposeModifierMissing"))
        assertTrue(record(without).readText().contains("\"composeLints\":false"))

        val alone = fail(app, "help", "-Pizzyds.composeLints=true")
        assertTrue(alone.output, alone.output.contains("izzyds.composeLints is given without -Pizzyds.lint=true"))
    }
}
