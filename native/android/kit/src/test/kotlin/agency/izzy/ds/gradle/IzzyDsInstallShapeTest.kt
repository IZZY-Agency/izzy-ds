package agency.izzy.ds.gradle

import java.io.File
import org.gradle.testkit.runner.GradleRunner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * P19: the kit as izzy-ds installs it. The files kit-files.json lists are copied to `<project>/.izzy-ds/android/`
 * with the rendered catalog beside them, the consumer includes that folder from its `pluginManagement`, and its
 * modules apply AGP and the Compose compiler plugin with versions. TestKit injects no plugin classpath here. The
 * project folder holds a non-ASCII letter (P15: the kit build writes its own folder into a properties resource).
 */
class IzzyDsInstallShapeTest : KitFixtureTest() {
    private val kitDir = File(System.getProperty("izzyds.kitTest.kitDir"))

    // kit-files.json's globs are file paths or `<folder>/**`; the test copies what they name.
    private fun installKit(project: File) {
        val target = File(project, ".izzy-ds/android")
        val globs = Regex("\"([^\"]+)\"").findAll(File(kitDir, "kit-files.json").readText()).map { it.groupValues[1] }.toList()
        for (glob in globs) {
            if (glob.endsWith("/**")) {
                val dir = glob.removeSuffix("/**")
                File(kitDir, dir).copyRecursively(File(target, dir))
            } else {
                File(kitDir, glob).copyTo(File(target, glob))
            }
        }
        // the install renders this file with renderKitCatalog; the kit's copy is that render (test/native/kit-catalog.test.ts)
        File(kitDir, "gradle/libs.versions.toml").copyTo(File(target, "gradle/libs.versions.toml"))
    }

    private fun module(project: File, name: String, library: Boolean, agp: String = "9.4.1") {
        val dir = File(project, name)
        File(fixtures, "minimal-app").copyRecursively(dir)
        File(dir, "settings.gradle.kts").delete()
        File(dir, "gradle.properties").delete()
        val build = File(dir, "build.gradle.kts")
        var text = build.readText()
            .replace("id(\"com.android.application\")", "id(\"com.android.${if (library) "library" else "application"}\") version \"$agp\"")
            .replace("id(\"org.jetbrains.kotlin.plugin.compose\")", "id(\"org.jetbrains.kotlin.plugin.compose\") version \"2.4.21\"")
        if (library) {
            text = text.replace(Regex("\\n\\s*applicationId = [^\\n]*"), "").replace(Regex("\\n\\s*targetSdk = [^\\n]*"), "")
                .replace("namespace = \"agency.izzy.ds.fixture\"", "namespace = \"agency.izzy.ds.fixture.lib\"")
        }
        build.writeText(text)
    }

    // A consumer as the install leaves it: the kit under .izzy-ds/android/, the tokens, and a module per name.
    private fun consumer(root: File, vararg modules: Pair<String, Boolean>, agp: String = "9.4.1"): File {
        val project = File(root, "consumer")
        installKit(project)
        File(fixtures, "tokens").copyRecursively(File(project, "tokens"))
        for ((name, library) in modules) module(project, name, library, agp)
        File(fixtures, "minimal-app/gradle.properties").copyTo(File(project, "gradle.properties"))
        File(project, "settings.gradle.kts").writeText(
            """
            // test input: a consumer's settings as izzy-ds's install leaves them
            pluginManagement {
                includeBuild(".izzy-ds/android")
                repositories {
                    google()
                    mavenCentral()
                    gradlePluginPortal()
                }
            }
            dependencyResolutionManagement {
                repositories {
                    google()
                    mavenCentral()
                }
            }
            rootProject.name = "consumer"
            include(${modules.joinToString { "\":${it.first}\"" }})
            """.trimIndent() + "\n",
        )
        return project
    }

    /** P14: the kit names an Android Gradle plugin it cannot work with, before it uses any of its APIs. */
    @Test
    fun anAndroidGradlePluginBelowTheKitsLowestFailsWithBothVersions() {
        val root = File(work, "install-old-agp").apply { deleteRecursively() }
        val project = consumer(root, "lib" to true, agp = "9.1.1")
        val result = GradleRunner.create()
            .withProjectDir(project)
            .withTestKitDir(testKitDir)
            .withArguments("help", "--console=plain", "--stacktrace")
            .forwardOutput()
            .buildAndFail()
        assertTrue(
            result.output,
            result.output.contains("izzy-ds needs the Android Gradle plugin 9.2.0 or a later 9.x; :lib applies 9.1.1."),
        )
    }

    @Test
    fun theInstalledKitBuildsAnAppAndALibraryWithTheirOwnVersionedPlugins() {
        val root = File(work, "install-École").apply { deleteRecursively() }
        val project = consumer(root, "app" to false, "lib" to true)
        fun gradle(vararg args: String) = GradleRunner.create()
            .withProjectDir(project)
            .withTestKitDir(testKitDir)
            .withArguments(*args, "--configuration-cache", "--console=plain", "--stacktrace")
            .forwardOutput()
            .build()

        val first = gradle(":app:assembleDebug", ":lib:assembleDebug")
        assertTrue(first.output, first.output.contains("Configuration cache entry stored."))
        val second = gradle(":app:assembleDebug", ":lib:assembleDebug")
        assertTrue(second.output, second.output.contains("Reusing configuration cache."))

        val out = File(root, "out")
        gradle(":app:testDebugUnitTest", "--tests", SEEN_TEST, "-Pizzyds.run=r1", "-Pizzyds.out=${out.absolutePath}")
        assertEquals("r1", seen(File(project, "app"))["izzyds.run"])
        assertTrue(File(out, "r1/module.json").readText().contains("\"module\":\":app\""))
        val again = gradle(":app:testDebugUnitTest", "--tests", SEEN_TEST, "-Pizzyds.run=r1", "-Pizzyds.out=${out.absolutePath}")
        assertTrue(again.output, again.output.contains("Reusing configuration cache."))
    }
}
