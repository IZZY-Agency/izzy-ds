package agency.izzy.ds.gradle

import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.dsl.CommonExtension
import com.android.build.api.variant.AndroidComponentsExtension
import java.io.File
import java.util.Properties
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project

/**
 * `agency.izzy.ds.android`: wires an Android app or library module for izzy-ds. In an ordinary build it adds only the
 * generated tokens to every variant, the gallery (API, activity, resources and activity-compose) to the debug variant,
 * the `izzyDs` extension, `izzyDsDiagnostics` and the detekt wiring. A run (`-Pizzyds.run`, or
 * `-Pandroid.testInstrumentationRunnerArguments.izzyds.run`) adds what the debug unit test or the debug androidTest
 * needs (RunModes.kt); `-Pizzyds.lint=true` is the Lint audit. Nothing of the gallery reaches a release build.
 */
class IzzyDsAndroidPlugin : Plugin<Project> {
    override fun apply(project: Project) {
        val ext = project.extensions.create("izzyDs", IzzyDsExtension::class.java)
        ext.screenshotsDir.convention(project.layout.projectDirectory.dir("src/test/screenshots"))
        ext.robolectricSdk.convention(DEFAULT_ROBOLECTRIC_SDK)

        val runs = RunProperties.read(project)
        var androidApplied = false
        for (id in ANDROID_PLUGINS) {
            project.pluginManager.withPlugin(id) {
                if (!androidApplied) {
                    androidApplied = true
                    configureAndroid(project, ext, runs)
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

    private fun configureAndroid(project: Project, ext: IzzyDsExtension, runs: RunProperties) {
        val kit = KitProperties.load()
        val lintOn = project.providers.gradleProperty("izzyds.lint").orNull == "true"
        val lintOut = lintOutput(project, lintOn)
        @Suppress("UNCHECKED_CAST")
        val components = project.extensions.getByType(AndroidComponentsExtension::class.java) as Components
        // The gallery activity's setContent (P02); debug only, like the gallery.
        project.dependencies.add("debugImplementation", kit.library("androidx-activity-compose"))
        if (runs.jvmRun != null) configureJvmRun(project, ext, kit, components, runs)
        if (runs.emulatorRun != null) configureEmulatorRun(project, ext, kit, components, runs)

        val diagnostics = project.tasks.register("izzyDsDiagnostics", IzzyDsDiagnosticsTask::class.java) {
            group = "verification"
            description = "Prints, as one JSON line, what the izzy-ds kit set in this module's Android build."
        }

        components.finalizeDsl { dsl ->
            val android = dsl as CommonExtension
            checkConfiguration(project, ext)
            // A run renders the debug build in the pseudo-locales too; an ordinary build keeps the module's setting.
            if (runs.run != null) android.buildTypes.findByName("debug")?.isPseudoLocalesEnabled = true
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
                    // what the debug unit test gets in this invocation: the kit sets it in a JVM run
                    "includeAndroidResources" to (runs.jvmRun != null || android.testOptions.unitTests.isIncludeAndroidResources),
                    "lintBaseline" to baseline?.let { relativePath(project, it) },
                    "lintCheckOnly" to android.lint.checkOnly.toList(),
                    "tokensDir" to relativePath(project, ext.tokensDir.get().asFile),
                    "roborazziPreviewTests" to (runs.jvmRun != null),
                    "robolectricSdk" to ext.robolectricSdk.get(),
                    "tester" to PREVIEW_TESTER,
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
            (variant.sources.kotlin ?: variant.sources.java).addDir(ext.tokensDir.get().asFile)
            if (variant.buildType != "debug") return@onVariants
            val sources = File(kit.kitDir, "sources")
            (variant.sources.kotlin ?: variant.sources.java).addDir(File(sources, "debug/kotlin"))
            variant.sources.res.addDir(File(sources, "debug/res"))
        }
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
        private val LINT_ID = Regex("^[A-Za-z][A-Za-z0-9_]*$")

        internal fun relativePath(project: Project, file: File): String =
            file.toPath().toAbsolutePath().normalize().let { abs ->
                project.projectDir.toPath().toAbsolutePath().normalize().relativize(abs).toString().replace(File.separatorChar, '/')
            }
    }
}

/** The kit build's generated resource: library coordinates from the kit catalog and the kit folder. */
internal class KitProperties(private val props: Properties) {
    val kitDir: File = File(props.getProperty("kitDir") ?: error("izzy-ds-kit.properties has no kitDir"))

    fun library(key: String): String = props.getProperty("lib.$key") ?: error("izzy-ds-kit.properties has no lib.$key")

    companion object {
        fun load(): KitProperties {
            val stream = IzzyDsAndroidPlugin::class.java.getResourceAsStream("/agency/izzy/ds/gradle/izzy-ds-kit.properties")
                ?: error("the izzy-ds kit was built without izzy-ds-kit.properties")
            // The kit build writes it as UTF-8 (its folder may hold any letter, P15); Properties.load(InputStream)
            // would read ISO-8859-1.
            return KitProperties(Properties().apply { stream.reader(Charsets.UTF_8).use { load(it) } })
        }
    }
}
