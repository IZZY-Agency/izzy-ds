package agency.izzy.ds.gradle

import java.io.File
import org.gradle.testkit.runner.TaskOutcome
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Lint audit mode (`-Pizzyds.lint=true`): the exported report is this invocation's or the build fails (P06, P10,
 * P11), the requested ids are really checked (P12), compose-lint-checks only with `izzyds.composeLints` (C2), and the
 * record beside the report says what the kit applied.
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
            "{\"version\":1,\"module\":\":\",\"variant\":\"debug\",\"checks\":[\"HardcodedText\"],\"composeLints\":false}",
            record(out).readText().trim(),
        )

        // a verified up-to-date report is this invocation's too
        val second = File(app, "../run-2/lint.xml")
        val again = build(app, *audit(app, second))
        assertEquals(TaskOutcome.UP_TO_DATE, again.task(":lintReportDebug")?.outcome)
        assertEquals(TaskOutcome.SUCCESS, again.task(":izzyDsLintReportDebug")?.outcome)
        assertEquals(setOf("HardcodedText"), ids(second))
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
            "{\"version\":1,\"module\":\":\",\"variant\":\"debug\",\"checks\":[\"HardcodedText\",\"ComposeModifierMissing\"],\"composeLints\":true}",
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
