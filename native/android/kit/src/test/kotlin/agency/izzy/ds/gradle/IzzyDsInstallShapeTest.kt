package agency.izzy.ds.gradle

import java.io.File
import org.gradle.testkit.runner.GradleRunner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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

    private companion object {
        const val FEATURE_PLUGIN = "FEATURE-ROBORAZZI "
    }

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

    // no plugin classpath from TestKit: the consumer's settings and plugins blocks bring every plugin
    private fun installed(project: File, vararg args: String) = GradleRunner.create()
        .withProjectDir(project)
        .withTestKitDir(testKitDir)
        .withArguments(*args, "--console=plain", "--stacktrace")
        .forwardOutput()

    // test input: the daemon logs every class it loads, with the JAR it came from
    private fun logLoadedClasses(project: File): File {
        val log = File(project.parentFile, "loaded-classes.log")
        val properties = File(project, "gradle.properties")
        val text = properties.readText().replace("-Dfile.encoding=UTF-8", "-Dfile.encoding=UTF-8 -Xlog:class+load=info:file=${log.absolutePath}")
        check(text != properties.readText()) { "gradle.properties has no org.gradle.jvmargs to extend" }
        properties.writeText(text)
        return log
    }

    private fun roborazziClasses(log: File): List<String> {
        val lines = log.readLines()
        assertTrue("the class log holds the kit's plugin", lines.any { " agency.izzy.ds.gradle." in it || "[class,load] java.lang.Object " in it })
        return lines.filter { "takahirom" in it.substringBefore(" source: ") }
    }

    /** P04: without a run the kit links against no Roborazzi class, so an older one on the classpath meets nothing. */
    @Test
    fun anOrdinaryBuildLoadsNoRoborazziClass() {
        val root = File(work, "install-classes").apply { deleteRecursively() }
        val project = consumer(root, "app" to false)
        val log = logLoadedClasses(project)
        installed(project, ":app:assembleDebug").build()
        assertTrue(log.readText().contains("agency.izzy.ds.gradle.IzzyDsAndroidPlugin"))
        assertEquals(emptyList<String>(), roborazziClasses(log))
    }

    private fun withoutKit(module: File) {
        val build = File(module, "build.gradle.kts")
        build.writeText(
            build.readText().replace(Regex("\\n\\s*id\\(\"agency.izzy.ds.android\"\\)"), "").replace(Regex("\\nizzyDs \\{[^}]*\\}"), ""),
        )
        File(module, "src/debug").deleteRecursively() // the fixture's AppGallery compiles against the kit
    }

    // test input: :app with the kit and a sibling library :feature with its own Roborazzi 1.60.0. Android's and Compose's
    // versions, Roborazzi's and the kit's request are each in the modules or in the root's plugins block.
    private fun siblingProject(
        case: String,
        kit: Boolean = true,
        androidAtRoot: Boolean = false,
        roborazziAtRoot: Boolean = false,
        kitAtRoot: Boolean = false,
    ): File {
        val root = File(work, "install-sibling-$case-$kit").apply { deleteRecursively() }
        val project = consumer(root, "app" to false, "feature" to true)
        if (!kit) withoutKit(File(project, "app"))
        withoutKit(File(project, "feature"))
        val roborazzi = "id(\"io.github.takahirom.roborazzi\")"
        val older = "$roborazzi version \"1.60.0\""
        val feature = File(project, "feature/build.gradle.kts")
        feature.writeText(
            feature.readText().replaceFirst("plugins {", "plugins {\n    ${if (roborazziAtRoot) roborazzi else older}") +
                "\ndependencies { testImplementation(\"io.github.takahirom.roborazzi:roborazzi:1.60.0\") }\n" +
                "// test input: the JAR the applied Roborazzi plugin's class came from\n" +
                "println(\"$FEATURE_PLUGIN\" + plugins.getPlugin(\"io.github.takahirom.roborazzi\")" +
                ".javaClass.protectionDomain.codeSource.location.path.substringAfterLast('/'))\n",
        )
        if (androidAtRoot) {
            for (module in listOf("app", "feature")) {
                val build = File(project, "$module/build.gradle.kts")
                build.writeText(build.readText().replace(" version \"9.4.1\"", "").replace(" version \"2.4.21\"", ""))
            }
            val declared = listOfNotNull(
                "id(\"com.android.application\") version \"9.4.1\"",
                "id(\"com.android.library\") version \"9.4.1\"",
                "id(\"org.jetbrains.kotlin.plugin.compose\") version \"2.4.21\"",
                older.takeIf { roborazziAtRoot },
                "id(\"agency.izzy.ds.android\")".takeIf { kitAtRoot },
            )
            File(project, "build.gradle.kts").writeText("plugins {\n" + declared.joinToString("") { "    $it apply false\n" } + "}\n")
        }
        return project
    }

    // :feature's Roborazzi: the plugin JAR its build script sees, and the libraries on its unit test classpath
    private fun featureRoborazzi(project: File): Pair<String, Set<String>> {
        val help = installed(project, ":feature:help").build().output
        val plugin = help.lines().single { it.startsWith(FEATURE_PLUGIN) }.removePrefix(FEATURE_PLUGIN)
        val report = installed(project, ":feature:dependencies", "--configuration", "debugUnitTestRuntimeClasspath").build().output
        return plugin to modules(report).filter { it.startsWith("io.github.takahirom.roborazzi:") }.toSet()
    }

    private fun assertFeatureKeepsItsRoborazzi(case: String, androidAtRoot: Boolean, roborazziAtRoot: Boolean) {
        fun measure(kit: Boolean) =
            featureRoborazzi(siblingProject(case, kit, androidAtRoot = androidAtRoot, roborazziAtRoot = roborazziAtRoot))
        val with = measure(kit = true)
        assertEquals(measure(kit = false), with)
        assertEquals("roborazzi-gradle-plugin-1.60.0.jar", with.first)
        assertTrue(with.second.toString(), "io.github.takahirom.roborazzi:roborazzi:1.60.0" in with.second)
        assertEquals(emptyList<String>(), with.second.filterNot { it.endsWith(":1.60.0") })
    }

    /** K01: a module that does not use the kit keeps its own Roborazzi, wherever the versions are declared. */
    @Test
    fun aSiblingModulesOwnRoborazziIsUntouchedByTheKitInTheApp() {
        assertFeatureKeepsItsRoborazzi("own-versions", androidAtRoot = false, roborazziAtRoot = false)
        assertFeatureKeepsItsRoborazzi("all-at-root", androidAtRoot = true, roborazziAtRoot = true)
        // the usual template: the root declares Android's plugins, :feature its own Roborazzi
        assertFeatureKeepsItsRoborazzi("android-at-root", androidAtRoot = true, roborazziAtRoot = false)
    }

    /**
     * Known limit (review K01): a parent project that requests the kit, even with `apply false`, has the kit's Roborazzi
     * on its classpath, and Gradle then refuses a child's versioned request. So the install requests the kit only in the
     * modules that use it. This pins Gradle's own message: a Gradle that behaves otherwise shows up here.
     */
    @Test
    fun knownLimitTheKitInAParentProjectRefusesAChildsVersionedRoborazzi() {
        val project = siblingProject("kit-at-root", androidAtRoot = true, kitAtRoot = true)
        val output = installed(project, ":feature:help").buildAndFail().output
        assertTrue(output, output.contains("Error resolving plugin [id: 'io.github.takahirom.roborazzi', version: '1.60.0']"))
        assertTrue(
            output,
            output.contains(
                "The request for this plugin could not be satisfied because the plugin is already on the classpath with " +
                    "an unknown version, so compatibility cannot be checked.",
            ),
        )
    }

    // test input: a project that already applies Roborazzi 1.60.0, with its runtime library, declared by the module or
    // by the root; with the kit, or the same project without it
    private fun olderRoborazziProject(declaredAtRoot: Boolean, kit: Boolean): File {
        val older = "id(\"io.github.takahirom.roborazzi\") version \"1.60.0\""
        val root = File(work, "install-roborazzi-$declaredAtRoot-$kit").apply { deleteRecursively() }
        val project = consumer(root, "app" to false)
        val build = File(project, "app/build.gradle.kts")
        if (!kit) withoutKit(File(project, "app"))
        var text = build.readText()
        if (declaredAtRoot) {
            text = text.replace(" version \"9.4.1\"", "").replace(" version \"2.4.21\"", "")
            File(project, "build.gradle.kts").writeText(
                """
                plugins {
                    id("com.android.application") version "9.4.1" apply false
                    id("org.jetbrains.kotlin.plugin.compose") version "2.4.21" apply false
                    $older apply false
                }
                """.trimIndent() + "\n",
            )
        }
        val own = if (declaredAtRoot) "id(\"io.github.takahirom.roborazzi\")" else older
        build.writeText(
            withoutLintBlock(text).replaceFirst("plugins {", "plugins {\n    $own") +
                "\ndependencies { testImplementation(\"io.github.takahirom.roborazzi:roborazzi:1.60.0\") }\n",
        )
        return project
    }

    private fun appTasks(output: String) = Regex("(?m)^> Task (:app:\\S+)").findAll(output).map { it.groupValues[1] }.toSet()

    /** P04 in the installed shape: the project's own older Roborazzi keeps its version and behaves as without the kit. */
    @Test
    fun aProjectsOlderRoborazziBehavesAsWithoutTheKit() {
        for (declaredAtRoot in listOf(false, true)) {
            val with = olderRoborazziProject(declaredAtRoot, kit = true)
            val without = olderRoborazziProject(declaredAtRoot, kit = false)
            val log = logLoadedClasses(with)

            val environment = installed(with, ":app:buildEnvironment").build().output
            assertFalse(environment, environment.contains("1.60.0 -> "))
            fun libraries(project: File) = modules(installed(project, ":app:dependencies", "--configuration", "debugUnitTestRuntimeClasspath").build().output)
                .filter { it.startsWith("io.github.takahirom.roborazzi:") }.toSet()
            assertEquals(libraries(without), libraries(with))
            assertTrue(libraries(with).toString(), libraries(with).contains("io.github.takahirom.roborazzi:roborazzi:1.60.0"))

            val tasks = arrayOf(":app:assembleDebug", ":app:recordRoborazziDebug")
            val expected = installed(without, *tasks).build().output
            val actual = installed(with, *tasks).build().output
            assertEquals(appTasks(expected), appTasks(actual))
            assertTrue(actual, appTasks(actual).contains(":app:recordRoborazziDebug"))

            val loaded = roborazziClasses(log)
            assertTrue("the project's own plugin was loaded", loaded.isNotEmpty())
            // every Roborazzi class read from a JAR comes from a 1.60.0 artifact (generated and lambda classes name no JAR)
            val fromJars = loaded.filter { " source: file:" in it }
            assertTrue(fromJars.toString(), fromJars.any { "roborazzi-gradle-plugin-1.60.0" in it })
            assertEquals(emptyList<String>(), fromJars.filterNot { "/1.60.0/" in it || "-1.60.0" in it })
        }
    }

    /** P04: a run needs the kit's Roborazzi; with an older one it stops before any test, naming what to change. */
    @Test
    fun aRunWithAnOlderRoborazziStopsNamingTheLineToChange() {
        for (declaredAtRoot in listOf(false, true)) {
            val project = olderRoborazziProject(declaredAtRoot, kit = true)
            val run = installed(project, ":app:testDebugUnitTest", "-Pizzyds.run=r1").buildAndFail().output
            assertTrue(
                run,
                run.contains(
                    "An izzy-ds run needs the Roborazzi Gradle plugin 1.77.0 or later; :app applies 1.60.0. Where the project " +
                        "declares it, change id(\"io.github.takahirom.roborazzi\") version \"1.60.0\" to version \"1.77.0\" " +
                        "(in a version catalog, the version it names).",
                ),
            )
            assertFalse(run, run.contains("> Task :app:"))
        }
    }

    /** P14: the kit names an Android Gradle plugin it cannot work with, before it uses any of its APIs. */
    @Test
    fun anAndroidGradlePluginBelowTheKitsLowestFailsWithBothVersions() {
        val root = File(work, "install-old-agp").apply { deleteRecursively() }
        val project = consumer(root, "lib" to true, agp = "9.1.1")
        val result = installed(project, "help").buildAndFail()
        assertTrue(
            result.output,
            result.output.contains("izzy-ds needs the Android Gradle plugin 9.2.0 or a later 9.x; :lib applies 9.1.1."),
        )
    }

    @Test
    fun theInstalledKitBuildsAnAppAndALibraryWithTheirOwnVersionedPlugins() {
        val root = File(work, "install-École").apply { deleteRecursively() }
        val project = consumer(root, "app" to false, "lib" to true)
        fun gradle(vararg args: String) = installed(project, *args, "--configuration-cache").build()

        val first = gradle(":app:assembleDebug", ":lib:assembleDebug")
        assertTrue(first.output, first.output.contains("Configuration cache entry stored."))
        val second = gradle(":app:assembleDebug", ":lib:assembleDebug")
        assertTrue(second.output, second.output.contains("Reusing configuration cache."))

        val out = File(root, "out")
        val args = arrayOf(
            ":app:testDebugUnitTest", "--tests", SEEN_TEST, "-Pizzyds.run=r1", "-Pizzyds.out=${out.absolutePath}",
            "-Pizzyds.record=:app:izzyDsRunRecordDebugUnitTest",
        )
        gradle(*args)
        assertEquals("r1", seen(File(project, "app"))["izzyds.run"])
        assertTrue(File(out, "r1/module.json").readText().contains("\"module\":\":app\""))
        val again = gradle(*args)
        assertTrue(again.output, again.output.contains("Reusing configuration cache."))

        // a Lint audit's build service and the action it adds to AGP's report task, stored and reused
        val report = File(root, "lint/lint.xml")
        val audit = arrayOf(":app:lintDebug", "-Pizzyds.lint=true", "-Pizzyds.lintOut=${report.absolutePath}")
        gradle(*audit)
        val reused = gradle(*audit)
        assertTrue(reused.output, reused.output.contains("Reusing configuration cache."))
        assertTrue(report.isFile && File(report.path + ".run.json").isFile)
        // the record's folders, from the configuration cache as well: the app's own, relative to the root project's
        assertTrue(File(report.path + ".run.json").readText().contains("\"projectDir\":\"app\",\"dependencyDirs\":[]"))
    }
}
