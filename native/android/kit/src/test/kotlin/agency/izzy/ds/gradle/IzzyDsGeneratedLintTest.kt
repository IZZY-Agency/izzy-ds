package agency.izzy.ds.gradle

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

/**
 * Issue #164: the plugin adds the generated tokens to the app's sources, so a team's own Lint run reports on them, and
 * the kit's audit, which drops incidents in generated files, does not show it. A raw `lintDebug` with every check on
 * and compose-lint-checks on Lint's classpath, over the generator's real output (fixtures/generated-tokens, kept equal
 * to it by test/adapters/android/kit-fixture-tokens.test.ts), must report nothing in those files, and compiling them
 * must give no warning.
 */
class IzzyDsGeneratedLintTest : KitFixtureTest() {
    private val kitDir = File(System.getProperty("izzyds.kitTest.kitDir"))

    @Test
    fun aTeamsOwnLintWithTheComposeLintsReportsNothingInTheGeneratedTokens() {
        val catalog = File(kitDir, "gradle/libs.versions.toml").readText()
        val composeLints = Regex("(?m)^compose-lint-checks = \"([^\"]+)\"").find(catalog)!!.groupValues[1]
        val app = fixture("minimal-app", "generated-lint") {
            withoutLintBlock(it).replace("../tokens/kotlin", "../generated-tokens/kotlin").replace(
                "dependencies {",
                """
                android {
                    lint {
                        // test input: a team's own Lint setup, as strict as Lint goes
                        checkAllWarnings = true
                        abortOnError = false
                        absolutePaths = true
                        xmlReport = true
                        xmlOutput = file("team-lint.xml")
                    }
                }

                dependencies {
                    // DsMaterialTheme.kt wraps MaterialTheme: an app that uses the generated theme has Material 3
                    implementation("androidx.compose.material3:material3")
                    lintChecks("com.slack.lint.compose:compose-lint-checks:$composeLints")
                """.trimIndent(),
            )
        }
        val tokens = File(app.parentFile, "generated-tokens")
        File(fixtures, "generated-tokens").copyRecursively(tokens)
        File(app, "src/main/kotlin/agency/izzy/ds/fixture/AppPreviews.kt").apply { parentFile.mkdirs() }.writeText(
            """
            // test input: the app's own multi-preview annotation without the Previews suffix (ComposePreviewNaming), so the
            // run is seen to apply the compose lints
            package agency.izzy.ds.fixture

            import androidx.compose.ui.tooling.preview.Preview

            @Preview(name = "a")
            @Preview(name = "b")
            annotation class AppScreens
            """.trimIndent() + "\n",
        )

        val result = build(app, ":compileDebugKotlin", ":lintDebug")

        val root = tokens.canonicalPath + File.separator
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(File(app, "team-lint.xml"))
        val issues = doc.getElementsByTagName("issue")
        val incidents = (0 until issues.length).flatMap { i ->
            val issue = issues.item(i) as Element
            val locations = issue.getElementsByTagName("location")
            (0 until locations.length).map { j ->
                val location = locations.item(j) as Element
                Triple(issue.getAttribute("id"), File(location.getAttribute("file")).canonicalPath, location.getAttribute("line"))
            }
        }
        val appPreviews = File(app, "src/main/kotlin/agency/izzy/ds/fixture/AppPreviews.kt").canonicalPath
        assertTrue(incidents.toString(), incidents.any { it.first == "ComposePreviewNaming" && it.second == appPreviews })
        val inTokens = incidents.filter { it.second.startsWith(root) }
            .map { "${it.first} ${it.second.removePrefix(root)}:${it.third}" }.sorted()
        assertEquals("Lint incidents in the generated tokens", emptyList<String>(), inTokens)

        val warnings = result.output.lines().filter { it.startsWith("w: ") && it.contains("generated-tokens") }
        assertEquals("Kotlin compile warnings in the generated tokens", emptyList<String>(), warnings)
    }

    /**
     * Issue #161: what an app without Material 3 meets. The generated DsMaterialTheme.kt imports it and is compiled into
     * every variant, so the compile fails in a file the team did not write. `izzy-ds doctor` and the install say it before
     * any build, with the line to add: test/adapters/android/app-needs.test.ts reads this same fixture's build file.
     */
    @Test
    fun anAppWithoutMaterial3FailsToCompileTheGeneratedMaterialTheme() {
        val app = fixture("minimal-app", "no-material3") { it.replace("../tokens/kotlin", "../generated-tokens/kotlin") }
        File(fixtures, "generated-tokens").copyRecursively(File(app.parentFile, "generated-tokens"))

        val result = fail(app, ":compileDebugKotlin")

        val errors = result.output.lines().filter { it.startsWith("e: ") }
        assertTrue(result.output, errors.any { it.contains("DsMaterialTheme.kt") && it.contains("material3") })
        assertEquals("errors outside DsMaterialTheme.kt", emptyList<String>(), errors.filterNot { it.contains("DsMaterialTheme.kt") })
    }
}
