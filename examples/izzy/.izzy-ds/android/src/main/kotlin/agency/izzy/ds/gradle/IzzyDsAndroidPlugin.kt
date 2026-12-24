package agency.izzy.ds.gradle

import com.android.build.api.dsl.CommonExtension
import com.android.build.api.variant.AndroidComponentsExtension
import java.io.File
import java.nio.file.Path
import java.util.Properties
import org.gradle.api.GradleException
import org.gradle.api.Plugin
import org.gradle.api.Project
import org.gradle.api.artifacts.Configuration
import org.gradle.api.artifacts.component.ModuleComponentSelector
import org.gradle.api.artifacts.result.UnresolvedDependencyResult

/**
 * `agency.izzy.ds.android`: wires an Android app or library module for izzy-ds. In an ordinary build it adds only the
 * generated tokens to every variant (with ui-tooling-preview, compile-only, which they import), the gallery (API,
 * activity, resources and activity-compose) to the debug variant, the `izzyDs` extension, `izzyDsDiagnostics` and the detekt wiring. A run (`-Pizzyds.run`, or
 * `-Pandroid.testInstrumentationRunnerArguments.izzyds.run`) adds what the debug unit test or the debug androidTest
 * needs (RunModes.kt); `-Pizzyds.lint=true` is the Lint audit. Nothing of the gallery reaches a release build.
 */
abstract class IzzyDsAndroidPlugin : Plugin<Project> {
    override fun apply(project: Project) {
        val ext = project.extensions.create("izzyDs", IzzyDsExtension::class.java)
        ext.screenshotsDir.convention(project.layout.projectDirectory.dir("src/test/screenshots"))
        ext.robolectricSdk.convention(DEFAULT_ROBOLECTRIC_SDK)

        val runs = RunProperties.read(project)
        val audit = LintAudit.read(project)
        var androidApplied = false
        for (id in ANDROID_PLUGINS) {
            project.pluginManager.withPlugin(id) {
                if (!androidApplied) {
                    androidApplied = true
                    configureAndroid(project, ext, runs, audit)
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

    private fun configureAndroid(project: Project, ext: IzzyDsExtension, runs: RunProperties, audit: LintAudit?) {
        @Suppress("UNCHECKED_CAST")
        val components = project.extensions.getByType(AndroidComponentsExtension::class.java) as Components
        // Before any API that differs between Android Gradle plugin versions (P14).
        checkAgpVersion(project.path, components.pluginVersion)
        val kit = KitProperties.load()
        // The gallery activity's setContent (P02); debug only, like the gallery.
        project.dependencies.add("debugImplementation", kit.library("androidx-activity-compose"))
        if (runs.jvmRun != null) configureJvmRun(project, ext, kit, components, runs)
        if (runs.emulatorRun != null) configureEmulatorRun(project, ext, kit, components, runs)
        if (audit != null) configureLintAudit(project, audit, kit, components)

        val diagnostics = project.tasks.register("izzyDsDiagnostics", IzzyDsDiagnosticsTask::class.java) {
            group = "verification"
            description = "Prints, as one JSON line, what the izzy-ds kit set in this module's Android build."
        }

        components.finalizeDsl { dsl ->
            val android = dsl as CommonExtension
            checkConfiguration(project, ext)
            // A run renders the debug build in the pseudo-locales too; an ordinary build keeps the module's setting.
            if (runs.run != null) android.buildTypes.findByName("debug")?.isPseudoLocalesEnabled = true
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

        // The generated tokens import ui-tooling-preview (DsMatrix.kt's @Preview), so every compile classpath that sees
        // them gets it: compile-only, so nothing more ships, and without a version, so the app's Compose BOM picks it.
        val tokensCompileOnly = project.configurations.dependencyScope(TOKENS_COMPILE_ONLY)
        project.dependencies.add(TOKENS_COMPILE_ONLY, PREVIEW_LIBRARY)

        components.onVariants(components.selector().all()) { variant ->
            (variant.sources.kotlin ?: variant.sources.java).addDir(ext.tokensDir.get().asFile)
            // the variant and the unit test, androidTest and test fixtures that compile against its sources
            for (component in variant.components) {
                component.compileConfiguration.extendsFrom(tokensCompileOnly.get())
                checkPreviewVersion(component.name, component.compileConfiguration)
            }
            if (variant.buildType != "debug") return@onVariants
            val sources = File(kit.kitDir, "sources")
            (variant.sources.kotlin ?: variant.sources.java).addDir(File(sources, "debug/kotlin"))
            variant.sources.res.addDir(File(sources, "debug/res"))
        }
    }

    // The library's version comes from the app's Compose BOM, or, with no BOM, from the app's versioned Compose UI: the
    // Gradle module metadata of androidx.compose.ui:ui requires ui-tooling-preview at ui's own version ("ui is in atomic
    // group androidx.compose.ui"; ui 1.9.2 and 1.12.1 have the constraint, 1.0.1 does not), so an app with versions
    // written out builds. Nothing gives a version when the classpath has no Compose version at all, typically a BOM on
    // debugImplementation only, seen from release. Gradle would then say only "Could not find
    // androidx.compose.ui:ui-tooling-preview:."; the kit says what to add. The check runs when the classpath resolves,
    // so a configuration-cache run gives it too.
    private fun checkPreviewVersion(component: String, classpath: Configuration) {
        val name = classpath.name
        classpath.incoming.afterResolve {
            val unversioned = resolutionResult.allDependencies.filterIsInstance<UnresolvedDependencyResult>().any {
                val requested = it.requested as? ModuleComponentSelector
                requested != null && "${requested.group}:${requested.module}" == PREVIEW_LIBRARY && requested.version.isEmpty()
            }
            if (unversioned) {
                throw GradleException(
                    "izzy-ds adds $PREVIEW_LIBRARY to the $component compile classpath ($name) without a version, because " +
                        "the generated tokens (DsMatrix.kt) import its @Preview, and nothing on that classpath gives it one: " +
                        "typically the Compose BOM is on debugImplementation only. Put the Compose BOM on implementation, " +
                        "implementation(platform(\"androidx.compose:compose-bom:<version>\")), or declare $PREVIEW_LIBRARY " +
                        "with a version.",
                )
            }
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
        const val PREVIEW_LIBRARY = "androidx.compose.ui:ui-tooling-preview"
        const val TOKENS_COMPILE_ONLY = "izzyDsTokensCompileOnly"
        private val ANDROID_PLUGINS = listOf("com.android.application", "com.android.library")

        internal fun relativePath(project: Project, file: File): String = pathFrom(project.projectDir.toPath(), file.toPath())

        /** [file] from [base], with `/`. Another file-system root (a second drive) has no relative form: absolute (P16). */
        internal fun pathFrom(base: Path, file: Path): String {
            val from = base.toAbsolutePath().normalize()
            val to = file.toAbsolutePath().normalize()
            val path = if (from.root == to.root) from.relativize(to) else to
            return path.toString().replace(File.separatorChar, '/')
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
