package agency.izzy.ds.gradle

import java.io.File
import org.gradle.testkit.runner.BuildResult
import org.gradle.testkit.runner.GradleRunner
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before

/**
 * Real Gradle builds of the fixtures under src/test/fixtures (test inputs), through TestKit with the kit on the plugin
 * classpath. They need the Android SDK; without ANDROID_HOME every test is skipped with that reason. Where the runs
 * live and how they are cleaned up: the comment on `tasks.test` in build.gradle.kts.
 */
abstract class KitFixtureTest {
    protected val fixtures = File(System.getProperty("izzyds.kitTest.fixtures"))
    protected val work = File(System.getProperty("izzyds.kitTest.work"))
    protected val testKitDir = File(System.getProperty("izzyds.kitTest.testKitDir"))

    @Before
    fun needsAndroidSdk() {
        val sdk = System.getenv("ANDROID_HOME")?.takeIf { it.isNotEmpty() }
        assumeTrue("ANDROID_HOME is not set: the kit's fixture builds need the Android SDK", sdk != null && File(sdk).isDirectory)
    }

    // A fresh copy of the fixture and of tokens/ under build/fixture-runs/<case>/, so the builds write nothing here.
    protected fun fixture(name: String, case: String, edit: (String) -> String = { it }): File {
        val root = File(work, case)
        root.deleteRecursively()
        File(fixtures, name).copyRecursively(File(root, name))
        File(fixtures, "tokens").copyRecursively(File(root, "tokens"))
        val build = File(root, "$name/build.gradle.kts")
        build.writeText(edit(build.readText()))
        return File(root, name)
    }

    protected fun runner(dir: File, vararg args: String): GradleRunner = GradleRunner.create()
        .withProjectDir(dir)
        .withTestKitDir(testKitDir)
        .withPluginClasspath()
        .withArguments(*args, "--console=plain", "--stacktrace")
        .forwardOutput()

    protected fun build(dir: File, vararg args: String): BuildResult = runner(dir, *args).build()

    protected fun fail(dir: File, vararg args: String): BuildResult = runner(dir, *args).buildAndFail()

    protected fun diagnosticsLine(result: BuildResult): String {
        val lines = result.output.lines().filter { it.startsWith("{\"pseudoLocales\"") }
        assertEquals("exactly one diagnostics line in:\n${result.output}", 1, lines.size)
        return lines.single()
    }

    /** The task names `tasks --all` lists. */
    protected fun taskNames(output: String): Set<String> =
        output.lines().mapNotNull { Regex("^([a-z][A-Za-z0-9]*)( - .*)?$").find(it)?.groupValues?.get(1) }.toSet()

    /** Every `group:name:version` a dependency report resolves (the version after `->` when a conflict moved it). */
    protected fun modules(report: String): Set<String> = report.lines().mapNotNull { line ->
        Regex("""(?:\+|\\)--- ([A-Za-z0-9._-]+:[A-Za-z0-9._-]+)(?::([^ ]+))?(?: -> ([^ ]+))?""").find(line)?.let { m ->
            "${m.groupValues[1]}:${m.groupValues[3].ifEmpty { m.groupValues[2] }}"
        }
    }.toSet()

    /** The modules of [configuration], resolved by a `dependencies` report; fails the test on an unresolved one. */
    protected fun resolved(dir: File, configuration: String, vararg args: String): Set<String> {
        val out = build(dir, "dependencies", "--configuration", configuration, *args).output
        check(!out.contains("FAILED")) { out }
        return modules(out)
    }

    /** The izzyds.* system properties SeenPropertiesTest recorded in the last run. */
    protected fun seen(app: File): Map<String, String> =
        File(app, "build/izzyds-seen.txt").readLines().filter { it.isNotEmpty() }
            .associate { it.substringBefore('=') to it.substringAfter('=') }

    protected companion object {
        const val SEEN_TEST = "agency.izzy.ds.fixture.SeenPropertiesTest"
        const val EMULATOR_RUN = "-Pandroid.testInstrumentationRunnerArguments.izzyds.run"

        /** Removes the fixture's lint { baseline } block, which lintVitalRelease would create and then abort on. */
        fun withoutLintBlock(text: String) = text.replace(Regex("\\n\\s*lint \\{[^}]*\\}"), "")
    }
}
