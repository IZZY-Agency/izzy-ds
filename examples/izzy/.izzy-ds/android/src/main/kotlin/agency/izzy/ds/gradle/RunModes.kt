package agency.izzy.ds.gradle

import com.android.build.api.dsl.CommonExtension
import com.android.build.api.variant.AndroidComponentsExtension
import com.android.build.api.variant.HasAndroidTest
import com.android.build.api.variant.HasHostTestsBuilder
import com.android.build.api.variant.HasUnitTest
import com.android.build.api.variant.HostTestBuilder
import com.android.build.api.variant.SourceDirectories
import com.android.build.api.variant.Variant
import com.android.build.api.variant.VariantBuilder
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import io.github.takahirom.roborazzi.GenerateComposePreviewRobolectricTestsTask
import io.github.takahirom.roborazzi.RoborazziExtension
import java.io.File
import org.gradle.api.Action
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.Project
import org.gradle.api.artifacts.result.UnresolvedDependencyResult
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.api.tasks.TaskProvider
import org.gradle.process.CommandLineArgumentProvider
import org.gradle.work.DisableCachingByDefault

/**
 * The izzy-ds run properties of this invocation, read and checked once when the plugin is applied (P13).
 * [jvmRun] is `-Pizzyds.run`, [emulatorRun] is `-Pandroid.testInstrumentationRunnerArguments.izzyds.run`, and [out] is
 * `-Pizzyds.out`, the folder that holds each run's folder.
 */
internal class RunProperties(val jvmRun: String?, val emulatorRun: String?, val out: File?) {
    val run: String? get() = jvmRun ?: emulatorRun

    companion object {
        const val EMULATOR_RUN = "android.testInstrumentationRunnerArguments.izzyds.run"

        /** The six properties the rendered stage passes to a JVM run; each reaches the debug unit test's JVM. */
        val JVM_RUN_PROPERTIES = listOf("izzyds.run", "izzyds.out", "izzyds.tier", "izzyds.components", "izzyds.brands", "izzyds.a11y")
        private val RUN_ID = Regex("^[A-Za-z0-9][A-Za-z0-9-]{0,63}$")

        fun read(project: Project): RunProperties {
            fun id(name: String) = project.providers.gradleProperty(name).orNull?.also {
                if (!RUN_ID.matches(it)) throw GradleException("$name must match ${RUN_ID.pattern}; got ${toJson(it)}.")
            }
            val jvm = id("izzyds.run")
            val emulator = id(EMULATOR_RUN)
            if (jvm != null && emulator != null && jvm != emulator) {
                throw GradleException("izzyds.run (${toJson(jvm)}) and $EMULATOR_RUN (${toJson(emulator)}) name different runs; one invocation is one run.")
            }
            val out = project.providers.gradleProperty("izzyds.out").orNull?.let { value ->
                File(value).also { if (!it.isAbsolute) throw GradleException("izzyds.out must be an absolute path; got ${toJson(value)}.") }
            }
            return RunProperties(jvm, emulator, out)
        }
    }
}

internal typealias Components = AndroidComponentsExtension<CommonExtension, VariantBuilder, Variant>

internal fun SourceDirectories?.addDir(dir: File) = this?.addStaticSourceDirectory(dir.absolutePath)

/**
 * JVM run mode: Roborazzi and its generated preview tests, Robolectric with the module's resources, the test
 * libraries, the kit's test sources and the six run properties, for the debug unit test only.
 */
@OptIn(ExperimentalRoborazziApi::class)
internal fun configureJvmRun(project: Project, ext: IzzyDsExtension, kit: KitProperties, components: Components, runs: RunProperties) {
    project.pluginManager.apply("io.github.takahirom.roborazzi")
    checkRoborazziVersion(project.path, needed = kit.library("roborazzi").substringAfterLast(':'))
    val roborazzi = project.extensions.getByType(RoborazziExtension::class.java)
    // In finalizeDsl, after the module's own script: in a run the kit's preview settings win over a Roborazzi set-up
    // the module has (P04); Roborazzi reads them in onVariants, which comes after.
    components.finalizeDsl { configurePreviewTests(roborazzi, ext) }

    val deps = project.dependencies
    for (key in listOf(
        "roborazzi", "roborazzi-compose", "roborazzi-compose-preview-scanner-support", "composable-preview-scanner",
        "robolectric", "junit", "accessibility-test-framework",
    )) {
        deps.add("testDebugImplementation", kit.library(key))
    }
    // No version: the app's Compose BOM decides it.
    deps.add("testDebugImplementation", "androidx.compose.ui:ui-test-junit4")
    // The activity Roborazzi's compose capture hosts a preview in, merged into the debug manifest Robolectric reads.
    deps.add("debugImplementation", "androidx.compose.ui:ui-test-manifest")
    // The preview scanner loads @Preview to read DsMatrix's previews: without the library on the unit test's runtime
    // classpath it finds none. The kit gives the tokens it compile-only, so the run adds it, again with no version: the
    // app's Compose BOM or Compose UI decides it, as for the compile classpath, whose check of the same unit test resolves
    // first and gives the kit's message when nothing does. An app that has it already gets the one version Gradle picks.
    deps.add("testDebugRuntimeOnly", IzzyDsAndroidPlugin.PREVIEW_LIBRARY)

    components.beforeVariants(components.selector().withBuildType("debug")) { builder ->
        (builder as? HasHostTestsBuilder)?.hostTests?.get(HostTestBuilder.UNIT_TEST_TYPE)?.includeAndroidResources = true
    }
    val record = runRecord(project, runs)
    val sources = File(kit.kitDir, "sources")
    components.onVariants(components.selector().all()) { variant ->
        val name = variant.name.replaceFirstChar { it.uppercase() }
        if (variant.buildType != "debug") {
            // Roborazzi 1.77.0 has no variant filter, and the variant's unit test requires the generator's folder: the
            // other variants' generators only leave that folder empty (C3).
            project.tasks.withType(GenerateComposePreviewRobolectricTestsTask::class.java)
                .matching { it.name == "generate${name}ComposePreviewRobolectricTests" }
                .configureEach {
                    val dir = outputDir
                    actions = listOf(Action { dir.get().asFile.let { d -> d.deleteRecursively(); d.mkdirs() } })
                }
            return@onVariants
        }
        val unitTest = (variant as? HasUnitTest)?.unitTest ?: return@onVariants
        unitTest.sources.let { s ->
            (s.kotlin ?: s.java).addDir(File(sources, "shared/kotlin"))
            (s.kotlin ?: s.java).addDir(File(sources, "test/kotlin"))
        }
        unitTest.configureTestTask { test ->
            for (key in RunProperties.JVM_RUN_PROPERTIES) {
                val value = project.providers.gradleProperty(key).orNull ?: continue
                test.inputs.property(key, value)
                test.systemProperty(key, value)
            }
            test.jvmArgumentProviders.add(
                project.objects.newInstance(KitPathsArguments::class.java).also {
                    it.renderMatrix.set(ext.renderMatrix)
                    it.screenshotsDir.set(ext.screenshotsDir.map { d -> d.asFile.absolutePath })
                    it.previewPackages.set(ext.previewPackages)
                },
            )
            // The run's results are written outside the build (izzyds.out) and the goldens are read from the module:
            // Gradle cannot see either, so a run test is never up to date and never taken from the build cache (P09).
            test.doNotTrackState("an izzy-ds run renders into izzyds.out and reads the goldens; every run renders again")
            if (record != null) test.dependsOn(record)
        }
    }
}

/**
 * A run's preview tests are generated by the Roborazzi Gradle plugin the module loads and run against the kit's Roborazzi
 * libraries. A project's own older plugin is kept (the kit only prefers its version), so a run names both versions here
 * instead of failing to compile the generated Kotlin. The loaded plugin states its version only in its JAR's name; a
 * name without one is not judged.
 */
@OptIn(ExperimentalRoborazziApi::class)
private fun checkRoborazziVersion(modulePath: String, needed: String) {
    val jar = RoborazziExtension::class.java.protectionDomain.codeSource?.location?.path ?: return
    val actual = Regex("roborazzi-gradle-plugin-(\\d+\\.\\d+\\.\\d+)[^/]*\\.jar$").find(jar)?.groupValues?.get(1) ?: return
    fun numbers(version: String) = version.substringBefore('-').split('.').map { it.toInt() }
    val older = numbers(actual).zip(numbers(needed)).firstOrNull { (a, n) -> a != n }?.let { (a, n) -> a < n } ?: false
    if (older) {
        throw GradleException(
            "An izzy-ds run needs the Roborazzi Gradle plugin $needed or later; $modulePath applies $actual. Where the project " +
                "declares it, change id(\"io.github.takahirom.roborazzi\") version \"$actual\" to version \"$needed\" " +
                "(in a version catalog, the version it names).",
        )
    }
}

@OptIn(ExperimentalRoborazziApi::class)
private fun configurePreviewTests(roborazzi: RoborazziExtension, ext: IzzyDsExtension) {
    roborazzi.generateComposePreviewRobolectricTests {
        enable.set(true)
        packages.set(ext.previewPackages)
        includePrivatePreviews.set(true)
        // The 1.77.0 plugin rejects a custom tester with includePrivatePreviews unless the tester applies
        // options().scanOptions itself, which IzzyDsPreviewTester does.
        useScanOptionParametersInTester.set(true)
        testerQualifiedClassName.set(IzzyDsAndroidPlugin.PREVIEW_TESTER)
        // Roborazzi's defaults with sdk replaced. MapProperty.put would drop the convention's other entries (its
        // default device qualifiers), and Gradle 9.7 has no insert.
        val defaults = robolectricConfig.get()
        robolectricConfig.set(ext.robolectricSdk.map { defaults + ("sdk" to "[$it]") })
    }
}

/**
 * Emulator run mode: the androidTest libraries, sources, assets and runner argument, for the debug androidTest only, and
 * ui-test-manifest on the debug app.
 */
internal fun configureEmulatorRun(project: Project, ext: IzzyDsExtension, kit: KitProperties, components: Components, runs: RunProperties) {
    val deps = project.dependencies
    // No version: the app's Compose BOM on androidTest decides it (C1 below).
    deps.add("androidTestDebugImplementation", "androidx.compose.ui:ui-test-junit4")
    deps.add("androidTestDebugImplementation", "androidx.compose.ui:ui-test-junit4-accessibility")
    deps.add("androidTestDebugImplementation", kit.library("androidx-test-runner"))
    deps.add("androidTestDebugImplementation", kit.library("androidx-test-ext-junit"))
    // The kit's own ATF, as in a JVM run: izzy-ds's judge reads result ids by a table made from the catalog's version, and
    // Compose's test library brings ATF at a version of its own. Gradle takes the higher of the two.
    deps.add("androidTestDebugImplementation", kit.library("accessibility-test-framework"))
    deps.add("androidTestUtil", kit.library("androidx-test-services"))
    // The kit's IzzyDsEmulatorCapabilityTest (Task 20) runs a Compose rule on ComponentActivity, which only this manifest
    // declares, and it must be in the app's APK: declared in the test APK, the activity resolves to another process.
    // Unversioned: the app's Compose BOM decides it. Task 24's emulator gallery test runs on the kit's own activity.
    deps.add("debugImplementation", "androidx.compose.ui:ui-test-manifest")

    val record = runRecord(project, runs)
    val sources = File(kit.kitDir, "sources")
    components.onVariants(components.selector().withBuildType("debug")) { variant ->
        val androidTest = (variant as? HasAndroidTest)?.androidTest ?: return@onVariants
        androidTest.sources.let { s ->
            (s.kotlin ?: s.java).addDir(File(sources, "shared/kotlin"))
            (s.kotlin ?: s.java).addDir(File(sources, "androidTest/kotlin"))
            s.assets.addDir(ext.renderMatrix.get().asFile.parentFile)
        }
        androidTest.instrumentationRunnerArguments.put("useTestStorageService", "true")
        // C1: the kit's unversioned Compose test libraries take their version from the app's Compose BOM on androidTest.
        // Without it Gradle would say only "Could not find androidx.compose.ui:ui-test-junit4:."; the kit names the line.
        val configuration = "${variant.name}AndroidTestRuntimeClasspath"
        project.configurations.named(configuration).configure {
            incoming.afterResolve {
                val unversioned = resolutionResult.allDependencies.filterIsInstance<UnresolvedDependencyResult>()
                    .map { it.requested.displayName }.filter { it.startsWith("androidx.compose.ui:ui-test-junit4") }
                if (unversioned.isNotEmpty()) {
                    throw GradleException(
                        "izzy-ds adds ${unversioned.joinToString()} to $configuration without a version, so that the app's " +
                            "Compose BOM picks it, but nothing gives androidTest a Compose version. Add " +
                            "androidTestImplementation(platform(<the app's Compose BOM>)) to the module's dependencies, " +
                            "with the BOM its implementation dependencies use.",
                    )
                }
            }
        }
        if (record != null) {
            val name = variant.name.replaceFirstChar { it.uppercase() }
            project.tasks.matching { it.name == "connected${name}AndroidTest" }.configureEach { dependsOn(record) }
        }
    }
}

// The run record task, registered once per module when the invocation is a run with izzyds.out.
private fun runRecord(project: Project, runs: RunProperties): TaskProvider<IzzyDsRunRecordTask>? {
    val out = runs.out ?: return null
    val run = runs.run ?: return null
    if ("izzyDsRunRecord" in project.tasks.names) return project.tasks.named("izzyDsRunRecord", IzzyDsRunRecordTask::class.java)
    return project.tasks.register("izzyDsRunRecord", IzzyDsRunRecordTask::class.java) {
        description = "Writes <izzyds.out>/<izzyds.run>/module.json: where this module and its build folder are."
        this.run.set(run)
        modulePath.set(project.path)
        projectDirPath.set(project.projectDir.canonicalPath)
        buildDirPath.set(project.layout.buildDirectory.map { it.asFile.canonicalPath })
        record.set(File(out, "$run/module.json").absolutePath)
    }
}

/**
 * `izzyDsRunRecord`: writes `<izzyds.out>/<izzyds.run>/module.json`, so izzy-ds never guesses where a module and its
 * build folder are. It runs before the tests of a run; never up to date (izzy-ds deletes the record between runs).
 */
@DisableCachingByDefault(because = "A small record izzy-ds deletes and requires again after every run.")
abstract class IzzyDsRunRecordTask : DefaultTask() {
    @get:Input abstract val run: Property<String>
    @get:Input abstract val modulePath: Property<String>
    @get:Input abstract val projectDirPath: Property<String>
    @get:Input abstract val buildDirPath: Property<String>

    @get:Internal abstract val record: Property<String>

    init {
        doNotTrackState("izzy-ds deletes the record between its invocations and requires it after each")
    }

    @TaskAction
    fun write() {
        val file = File(record.get())
        file.parentFile.mkdirs()
        val json = toJson(
            linkedMapOf(
                "version" to 1, "run" to run.get(), "module" to modulePath.get(), "projectDir" to projectDirPath.get(),
                "buildDir" to buildDirPath.get(),
            ),
        )
        file.writeText("$json\n")
    }
}

/**
 * The render matrix, the screenshots folder and the preview packages (the kit's run-start test scans them for the run's
 * plan, as Roborazzi's generated test does), as test JVM system properties; the matrix is a relocatable input.
 */
abstract class KitPathsArguments : CommandLineArgumentProvider {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val renderMatrix: RegularFileProperty

    // Where the tester reads and writes goldens; not an input (a run test is untracked anyway, P09).
    @get:Internal
    abstract val screenshotsDir: Property<String>

    @get:Input
    abstract val previewPackages: ListProperty<String>

    override fun asArguments(): Iterable<String> = listOf(
        "-Dizzyds.matrix=${renderMatrix.get().asFile.absolutePath}",
        "-Dizzyds.screenshots=${screenshotsDir.get()}",
        "-Dizzyds.previewPackages=${previewPackages.get().joinToString(",")}",
    )
}
