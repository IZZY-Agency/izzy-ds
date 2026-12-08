package agency.izzy.ds.gradle

import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.dsl.CommonExtension
import com.android.build.api.variant.AndroidComponentsExtension
import com.android.build.api.variant.HasAndroidTest
import com.android.build.api.variant.HasUnitTest
import com.android.build.api.variant.SourceDirectories
import com.android.build.api.variant.Variant
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import io.github.takahirom.roborazzi.RoborazziExtension
import java.io.File
import java.util.Properties
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.testing.Test
import org.gradle.process.CommandLineArgumentProvider

/**
 * `agency.izzy.ds.android`: wires an Android app or library module for izzy-ds. It adds the generated tokens to every
 * variant, the kit's gallery sources to the debug variant only, the test libraries and the Roborazzi preview tests,
 * and, when izzy-ds runs Lint, the settings it needs. Nothing of the gallery reaches a release build.
 */
class IzzyDsAndroidPlugin : Plugin<Project> {
    override fun apply(project: Project) {
        val ext = project.extensions.create("izzyDs", IzzyDsExtension::class.java)
        ext.screenshotsDir.convention(project.layout.projectDirectory.dir("src/test/screenshots"))
        ext.robolectricSdk.convention(DEFAULT_ROBOLECTRIC_SDK)

        var androidApplied = false
        for (id in ANDROID_PLUGINS) {
            project.pluginManager.withPlugin(id) {
                if (!androidApplied) {
                    androidApplied = true
                    configureAndroid(project, ext)
                }
            }
        }
        configureDetekt(project, ext, "io.gitlab.arturbosch.detekt", "izzyds.detektRulesJarV1", "izzy-ds-detekt-rules-v1.jar")
        configureDetekt(project, ext, "dev.detekt", "izzyds.detektRulesJarV2", "izzy-ds-detekt-rules-v2.jar")
        project.afterEvaluate {
            if (!androidApplied) {
                throw GradleException(
                    "The izzy-ds plugin (agency.izzy.ds.android) applies to a com.android.application or com.android.library " +
                        "module; ${project.path} applies neither.",
                )
            }
        }
    }

    // generateComposePreviewRobolectricTests is Roborazzi's experimental API; its 1.77.0 shape is the one this kit pins.
    @OptIn(ExperimentalRoborazziApi::class)
    private fun configureAndroid(project: Project, ext: IzzyDsExtension) {
        val kit = KitProperties.load()
        val lintOn = project.providers.gradleProperty("izzyds.lint").orNull == "true"
        val lintOut = lintOutput(project, lintOn)
        addDependencies(project, kit)

        project.pluginManager.apply("io.github.takahirom.roborazzi")
        val roborazzi = project.extensions.getByType(RoborazziExtension::class.java)
        roborazzi.generateComposePreviewRobolectricTests {
            enable.set(true)
            packages.set(ext.previewPackages)
            includePrivatePreviews.set(true)
            // The 1.77.0 plugin rejects a custom tester with includePrivatePreviews unless the tester applies
            // options().scanOptions itself, which IzzyDsPreviewTester does.
            useScanOptionParametersInTester.set(true)
            testerQualifiedClassName.set(PREVIEW_TESTER)
            // Roborazzi's defaults with sdk replaced. MapProperty.put would drop the convention's other entries (its
            // default device qualifiers), and Gradle 9.7 has no insert.
            val defaults = robolectricConfig.get()
            robolectricConfig.set(ext.robolectricSdk.map { defaults + ("sdk" to "[$it]") })
        }

        val diagnostics = project.tasks.register("izzyDsDiagnostics", IzzyDsDiagnosticsTask::class.java) {
            group = "verification"
            description = "Prints, as one JSON line, what the izzy-ds kit set in this module's Android build."
        }

        @Suppress("UNCHECKED_CAST")
        val components = project.extensions.getByType(AndroidComponentsExtension::class.java) as AndroidComponentsExtension<Any, *, Variant>
        components.finalizeDsl { dsl ->
            val android = dsl as CommonExtension
            checkConfiguration(project, ext)
            android.buildTypes.findByName("debug")?.isPseudoLocalesEnabled = true
            android.testOptions.unitTests.isIncludeAndroidResources = true
            android.defaultConfig.testInstrumentationRunnerArguments["useTestStorageService"] = "true"
            if (lintOn) {
                android.lint.baseline = null
                android.lint.checkOnly.clear()
                android.lint.checkOnly.addAll(lintChecks(project))
                android.lint.abortOnError = false
                android.lint.absolutePaths = true
            }
            val baseline = android.lint.baseline
            val diagnosticsLine = toJson(
                linkedMapOf(
                    "pseudoLocales" to linkedMapOf("debug" to (android.buildTypes.findByName("debug")?.isPseudoLocalesEnabled ?: false)),
                    "includeAndroidResources" to android.testOptions.unitTests.isIncludeAndroidResources,
                    "lintBaseline" to baseline?.let { relativePath(project, it) },
                    "lintCheckOnly" to android.lint.checkOnly.toList(),
                    "tokensDir" to relativePath(project, ext.tokensDir.get().asFile),
                    "roborazziPreviewTests" to roborazzi.generateComposePreviewRobolectricTests.enable.get(),
                    "robolectricSdk" to ext.robolectricSdk.get(),
                    "tester" to roborazzi.generateComposePreviewRobolectricTests.testerQualifiedClassName.get(),
                ),
            )
            diagnostics.configure { json.set(diagnosticsLine) }
        }

        components.onVariants(components.selector().all()) { variant ->
            if (lintOut != null) {
                val name = variant.name.replaceFirstChar { it.uppercase() }
                val copy = project.tasks.register("izzyDsLintReport$name", IzzyDsLintReportTask::class.java) {
                    description = "Copies the $name Lint XML report to izzyds.lintOut."
                    report.set(variant.artifacts.get(SingleArtifact.LINT_XML_REPORT))
                    destination.set(lintOut)
                }
                project.tasks.matching { it.name == "lint$name" }.configureEach { finalizedBy(copy) }
            }
            (variant.sources.kotlin ?: variant.sources.java)?.addStaticSourceDirectory(ext.tokensDir.get().asFile.absolutePath)
            if (variant.buildType != "debug") return@onVariants
            val sources = File(kit.kitDir, "sources")
            fun SourceDirectories?.add(dir: File) = this?.addStaticSourceDirectory(dir.absolutePath)
            (variant.sources.kotlin ?: variant.sources.java).add(File(sources, "debug/kotlin"))
            variant.sources.res.add(File(sources, "debug/res"))
            (variant as? HasUnitTest)?.unitTest?.sources?.let { s ->
                (s.kotlin ?: s.java).add(File(sources, "shared/kotlin"))
                (s.kotlin ?: s.java).add(File(sources, "test/kotlin"))
            }
            (variant as? HasAndroidTest)?.androidTest?.sources?.let { s ->
                (s.kotlin ?: s.java).add(File(sources, "shared/kotlin"))
                (s.kotlin ?: s.java).add(File(sources, "androidTest/kotlin"))
                s.assets.add(ext.renderMatrix.get().asFile.parentFile)
            }
        }

        configureTests(project, ext)
    }

    // Each `izzyds.*` Gradle property reaches every test JVM as a system property of the same name, and is a task input,
    // so a new run id (izzyds.run) always runs the tests again: neither UP-TO-DATE nor the build cache answers for an
    // earlier run. An absent property is neither passed nor declared.
    private fun configureTests(project: Project, ext: IzzyDsExtension) {
        val props = project.providers.gradlePropertiesPrefixedBy("izzyds.")
        project.tasks.withType(Test::class.java).configureEach {
            val values = props.get().toSortedMap()
            values["izzyds.run"]?.let { run ->
                if (!RUN_ID.matches(run)) {
                    throw GradleException("izzyds.run must match ${RUN_ID.pattern}; got ${toJson(run)}.")
                }
            }
            for ((key, value) in values) {
                inputs.property(key, value)
                systemProperty(key, value)
            }
            jvmArgumentProviders.add(
                project.objects.newInstance(KitPathsArguments::class.java).also {
                    it.renderMatrix.set(ext.renderMatrix)
                    it.screenshotsDir.set(ext.screenshotsDir.map { d -> d.asFile.absolutePath })
                },
            )
        }
    }

    private fun addDependencies(project: Project, kit: KitProperties) {
        val deps = project.dependencies
        for (key in listOf(
            "roborazzi", "roborazzi-compose", "roborazzi-compose-preview-scanner-support", "composable-preview-scanner",
            "robolectric", "junit", "accessibility-test-framework",
        )) {
            deps.add("testImplementation", kit.library(key))
        }
        // No version: the app's Compose BOM decides it.
        deps.add("testImplementation", "androidx.compose.ui:ui-test-junit4")
        deps.add("androidTestImplementation", "androidx.compose.ui:ui-test-junit4")
        deps.add("androidTestImplementation", "androidx.compose.ui:ui-test-junit4-accessibility")
        deps.add("androidTestImplementation", kit.library("androidx-test-runner"))
        deps.add("androidTestImplementation", kit.library("androidx-test-ext-junit"))
        deps.add("androidTestUtil", kit.library("androidx-test-services"))
        deps.add("debugImplementation", "androidx.compose.ui:ui-test-manifest")
    }

    // A detekt Gradle plugin gets the izzy-ds rules JAR of its engine: the Gradle property when set, else the JAR in
    // izzy-ds's package under izzyDs.packageDir. Without either, the build fails: the kit never guesses node_modules.
    private fun configureDetekt(project: Project, ext: IzzyDsExtension, pluginId: String, property: String, jar: String) {
        project.pluginManager.withPlugin(pluginId) {
            val explicit = project.providers.gradleProperty(property)
            val path = explicit.map { project.layout.projectDirectory.file(it).asFile }
                .orElse(ext.packageDir.map { it.file("node_modules/izzy-ds/native-dist/android/$jar").asFile })
            project.dependencies.add("detektPlugins", project.files(path))
            project.afterEvaluate {
                if (!explicit.isPresent && !ext.packageDir.isPresent) {
                    throw GradleException(
                        "The $pluginId Gradle plugin is applied, so izzy-ds adds its rules JAR to detektPlugins, but " +
                            "izzyDs.packageDir is not set (the folder holding node_modules/izzy-ds; izzy-ds init sets it) " +
                            "and neither is the Gradle property $property.",
                    )
                }
            }
        }
    }

    // -Pizzyds.lintOut: the absolute path izzy-ds reads the Lint XML report from; only with -Pizzyds.lint=true.
    private fun lintOutput(project: Project, lintOn: Boolean): File? {
        val value = project.providers.gradleProperty("izzyds.lintOut").orNull ?: return null
        if (!lintOn) throw GradleException("izzyds.lintOut is given without -Pizzyds.lint=true; it only applies to an izzy-ds Lint run.")
        val file = File(value)
        if (!file.isAbsolute) throw GradleException("izzyds.lintOut must be an absolute path; got ${toJson(value)}.")
        return file
    }

    private fun lintChecks(project: Project): List<String> {
        val csv = project.providers.gradleProperty("izzyds.lintChecks").orNull ?: "HardcodedText"
        val ids = csv.split(',').map { it.trim() }.filter { it.isNotEmpty() }
        val bad = ids.filterNot { LINT_ID.matches(it) }
        if (ids.isEmpty() || bad.isNotEmpty()) {
            throw GradleException("izzyds.lintChecks must be a comma-separated list of Lint issue ids; got ${toJson(csv)}.")
        }
        return ids
    }

    // A missing or wrong path in izzyDs { } is a configuration error naming the property and the command that makes
    // what it points at, never a stack trace from a later task.
    private fun checkConfiguration(project: Project, ext: IzzyDsExtension) {
        fun missing(property: String, what: String): Nothing = throw GradleException("izzyDs.$property is not set in ${project.path}: $what")
        val tokens = ext.tokensDir.orNull?.asFile ?: missing("tokensDir", "it is the generated Kotlin of the design tokens, which izzy-ds init sets.")
        if (!tokens.isDirectory) {
            throw GradleException(
                "izzyDs.tokensDir points at ${relativePath(project, tokens)}, which is not a folder: run izzy-ds build to generate the Android tokens.",
            )
        }
        val matrix = ext.renderMatrix.orNull?.asFile ?: missing("renderMatrix", "it is the generated render matrix, which izzy-ds init sets.")
        if (!matrix.isFile) {
            throw GradleException(
                "izzyDs.renderMatrix points at ${relativePath(project, matrix)}, which is not a file: run izzy-ds build to generate it.",
            )
        }
        if (ext.previewPackages.getOrElse(emptyList()).isEmpty()) {
            missing("previewPackages", "it lists the packages whose @Preview functions izzy-ds renders, which izzy-ds init sets.")
        }
        val pkg = ext.packageDir.orNull?.asFile
        if (pkg != null && !pkg.isDirectory) {
            throw GradleException(
                "izzyDs.packageDir points at ${relativePath(project, pkg)}, which is not a folder: it is the folder holding " +
                    "node_modules/izzy-ds (config.packageDir), which izzy-ds init sets.",
            )
        }
    }

    companion object {
        const val PREVIEW_TESTER = "agency.izzy.ds.kit.IzzyDsPreviewTester"
        const val DEFAULT_ROBOLECTRIC_SDK = 35
        private val ANDROID_PLUGINS = listOf("com.android.application", "com.android.library")
        private val RUN_ID = Regex("^[A-Za-z0-9][A-Za-z0-9-]{0,63}$")
        private val LINT_ID = Regex("^[A-Za-z][A-Za-z0-9_]*$")

        internal fun relativePath(project: Project, file: File): String =
            file.toPath().toAbsolutePath().normalize().let { abs ->
                project.projectDir.toPath().toAbsolutePath().normalize().relativize(abs).toString().replace(File.separatorChar, '/')
            }
    }
}

/** The render matrix and the screenshots folder, as test JVM system properties; the matrix is a relocatable input. */
abstract class KitPathsArguments : CommandLineArgumentProvider {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val renderMatrix: RegularFileProperty

    // Where the tester reads and writes goldens; not an input (an absolute path would tie the test task to the machine).
    @get:Internal
    abstract val screenshotsDir: Property<String>

    override fun asArguments(): Iterable<String> = listOf(
        "-Dizzyds.matrix=${renderMatrix.get().asFile.absolutePath}",
        "-Dizzyds.screenshots=${screenshotsDir.get()}",
    )
}

/** The kit build's generated resource: library coordinates from the kit catalog and the kit folder. */
internal class KitProperties(private val props: Properties) {
    val kitDir: File = File(props.getProperty("kitDir") ?: error("izzy-ds-kit.properties has no kitDir"))

    fun library(key: String): String = props.getProperty("lib.$key") ?: error("izzy-ds-kit.properties has no lib.$key")

    companion object {
        fun load(): KitProperties {
            val stream = IzzyDsAndroidPlugin::class.java.getResourceAsStream("/agency/izzy/ds/gradle/izzy-ds-kit.properties")
                ?: error("the izzy-ds kit was built without izzy-ds-kit.properties")
            return KitProperties(Properties().apply { stream.use { load(it) } })
        }
    }
}
