package agency.izzy.ds.gradle

import com.android.build.api.artifact.SingleArtifact
import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.concurrent.ConcurrentHashMap
import javax.xml.parsers.DocumentBuilderFactory
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.Project
import org.gradle.api.artifacts.component.ProjectComponentIdentifier
import org.gradle.api.artifacts.result.ResolvedComponentResult
import org.gradle.api.artifacts.result.ResolvedDependencyResult
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.MapProperty
import org.gradle.api.provider.Property
import org.gradle.api.services.BuildService
import org.gradle.api.services.BuildServiceParameters
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

/**
 * Lint audit mode, `-Pizzyds.lint=true` (the source stage). The four properties: `izzyds.lint`, `izzyds.lintChecks`
 * (the ids Lint is restricted to; default HardcodedText), `izzyds.lintOut` (where the variant's XML report is exported,
 * with `<lintOut>.run.json` beside it) and `izzyds.composeLints` (compose-lint-checks on Lint's classpath).
 * The caller passes `-Pandroid.experimental.lint.defaultBaselineConvention=false` too, so no baseline applies by
 * AGP's convention. The audit checks the module's project dependencies as well (`lint.checkDependencies`), so a
 * feature module's layout is reported; a team's own `lint` run keeps the scope its build gives it.
 */
internal class LintAudit(val checks: List<String>, val out: File?, val composeLints: Boolean) {
    companion object {
        private val LINT_ID = Regex("^[A-Za-z][A-Za-z0-9_]*$")

        /** The audit of this invocation, or null outside one; its properties are checked here, at apply. */
        fun read(project: Project): LintAudit? {
            val p = project.providers
            val on = p.gradleProperty("izzyds.lint").orNull == "true"
            val lintOut = p.gradleProperty("izzyds.lintOut").orNull
            val composeLints = p.gradleProperty("izzyds.composeLints").orNull == "true"
            if (!on) {
                if (lintOut != null) throw GradleException("izzyds.lintOut is given without -Pizzyds.lint=true; it only applies to an izzy-ds Lint run.")
                if (composeLints) throw GradleException("izzyds.composeLints is given without -Pizzyds.lint=true; it only applies to an izzy-ds Lint run.")
                return null
            }
            val out = lintOut?.let { value ->
                File(value).also { if (!it.isAbsolute) throw GradleException("izzyds.lintOut must be an absolute path; got ${toJson(value)}.") }
            }
            val csv = p.gradleProperty("izzyds.lintChecks").orNull ?: "HardcodedText"
            val ids = csv.split(',').map { it.trim() }.filter { it.isNotEmpty() }
            if (ids.isEmpty() || ids.any { !LINT_ID.matches(it) }) {
                throw GradleException("izzyds.lintChecks must be a comma-separated list of Lint issue ids; got ${toJson(csv)}.")
            }
            return LintAudit(ids, out, composeLints)
        }
    }
}

internal fun configureLintAudit(project: Project, audit: LintAudit, kit: KitProperties, components: Components) {
    if (audit.composeLints) project.dependencies.add("lintChecks", kit.library("compose-lint-checks"))
    components.finalizeDsl { android ->
        val lint = android.lint
        lint.baseline = null
        lint.checkOnly.clear()
        lint.checkOnly.addAll(audit.checks)
        lint.abortOnError = false
        // The app's library modules too: the record names the folders this covered (IzzyDsLintReportTask.dependencyDirs)
        lint.checkDependencies = true
        // Absolute file paths in the report: the source stage gives no analysis base.
        lint.absolutePaths = true
        // P12: the requested ids are checked and reported whatever the module set. xmlReport is deprecated in AGP 9.4.1
        // but still switches the XML report off when false.
        @Suppress("DEPRECATION")
        lint.xmlReport = true
        lint.ignoreWarnings = false
        lint.disable.removeAll(audit.checks.toSet())
        lint.ignore.removeAll(audit.checks.toSet())
        lint.enable.addAll(audit.checks)
        refuseSilencingLintXml(project, lint.lintConfig, audit.checks)
    }
    val runs = project.gradle.sharedServices.registerIfAbsent("izzyDsLintRuns", IzzyDsLintRuns::class.java) {}
    // Each project of this build by its build-tree path, as its folder relative to the root project's: read at
    // configuration time (paths and folders are fixed by then), so the configuration cache holds.
    val folders = project.rootProject.allprojects.associate { it.buildTreePath to rootRelative(project, it.projectDir) }
    components.onVariants(components.selector().all()) { variant ->
        val name = variant.name.replaceFirstChar { it.uppercase() }
        val reportTasks = project.tasks.matching { it.name == "lintReport$name" }
        // An audit's report is this invocation's own: AGP's report task always runs (it is not cacheable).
        reportTasks.configureEach { outputs.upToDateWhen { false } }
        val out = audit.out ?: return@onVariants
        // K03: whatever fails after it, no earlier export is left at the destination. preBuild is the variant's first
        // task, so a compile failure comes after it too.
        val clean = project.tasks.register("izzyDsLintClean$name", IzzyDsLintCleanTask::class.java) {
            description = "Removes an earlier export at izzyds.lintOut before the $name Lint run."
            destination.set(out.absolutePath)
        }
        val afterClean = setOf(
            "pre${name}Build", "lintAnalyze$name", "lintAnalyze${name}AndroidTest", "lintAnalyze${name}UnitTest",
            "lintAnalyze${name}TestFixtures", "lintReport$name",
        )
        project.tasks.matching { it.name in afterClean }.configureEach { dependsOn(clean) }
        // K08: the report task's last action marks it, before any task that depends on it can start. A task that is
        // excluded, disabled, skipped or failing never gets there.
        reportTasks.configureEach {
            usesService(runs)
            doLast { runs.get().markReported(path) }
        }
        val copy = project.tasks.register("izzyDsLintReport$name", IzzyDsLintReportTask::class.java) {
            description = "Exports the $name Lint XML report to izzyds.lintOut, with its run record."
            report.set(variant.artifacts.get(SingleArtifact.LINT_XML_REPORT))
            destination.set(out.absolutePath)
            producer.set("${project.path.removeSuffix(":")}:lintReport$name")
            module.set(project.path)
            this.variant.set(variant.name)
            checks.set(audit.checks)
            composeLints.set(audit.composeLints)
            projectDir.set(rootRelative(project, project.projectDir))
            projectFolders.set(folders)
            runtimeGraph.set(variant.runtimeConfiguration.incoming.resolutionResult.rootComponent)
            lintRuns.set(runs)
            usesService(runs)
        }
        project.tasks.matching { it.name == "lint$name" }.configureEach { finalizedBy(copy) }
    }
}

/** [dir] relative to the root project's folder, `/`-separated; `.` for the root itself. */
private fun rootRelative(project: Project, dir: File): String =
    project.rootDir.toPath().relativize(dir.toPath()).joinToString("/").ifEmpty { "." }

// A lint.xml can't be switched off for one invocation: one that silences a requested id fails the audit, naming it.
private fun refuseSilencingLintXml(project: Project, lintConfig: File?, checks: List<String>) {
    val candidates = buildList {
        lintConfig?.let { add(it) }
        var dir: File? = project.projectDir
        val root = project.rootDir.canonicalFile
        while (dir != null) {
            add(File(dir, "lint.xml"))
            if (dir.canonicalFile == root) break
            dir = dir.parentFile
        }
    }.filter { it.isFile }.distinctBy { it.canonicalPath }
    for (file in candidates) {
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
        val issues = doc.getElementsByTagName("issue")
        for (i in 0 until issues.length) {
            val issue = issues.item(i) as org.w3c.dom.Element
            val ids = issue.getAttribute("id").split(',').map { it.trim() }
            val hit = checks.filter { it in ids || "all" in ids }
            val silences = issue.getAttribute("severity") == "ignore" || issue.getElementsByTagName("ignore").length > 0
            if (hit.isNotEmpty() && silences) {
                throw GradleException(
                    "${IzzyDsAndroidPlugin.relativePath(project, file)} silences ${hit.joinToString()} (<issue id=\"${issue.getAttribute("id")}\" …>), " +
                        "which this izzy-ds Lint run checks; izzy-ds can't override a lint.xml for one run. Remove that setting " +
                        "or the id from the checks.",
                )
            }
        }
    }
}

/** The Lint report tasks that ran to their end in this invocation, and the claimed lintOuts. */
abstract class IzzyDsLintRuns : BuildService<BuildServiceParameters.None> {
    private val reported = ConcurrentHashMap.newKeySet<String>()
    private val claims = ConcurrentHashMap<String, String>()

    fun markReported(path: String) {
        reported.add(path)
    }

    fun reported(path: String) = path in reported

    /** The task that already claimed [destination] in this invocation, or null when [task] is the first. */
    fun claim(destination: String, task: String): String? = claims.putIfAbsent(destination, task)?.takeIf { it != task }
}

/** `izzyDsLintClean<Variant>`: removes the export and the record of an earlier audit, or fails the build (K03). */
@DisableCachingByDefault(because = "It removes files; there is nothing to reuse.")
abstract class IzzyDsLintCleanTask : DefaultTask() {
    @get:Internal abstract val destination: Property<String>

    @TaskAction
    fun clean() {
        for (file in listOf(File(destination.get()), File(destination.get() + ".run.json"))) {
            try {
                Files.deleteIfExists(file.toPath())
            } catch (e: IOException) {
                throw GradleException("izzy-ds could not remove an earlier Lint export at ${file.path}: $e", e)
            }
        }
    }
}

/**
 * `izzyDsLintReport<Variant>`: after `lint<Variant>`, exports the variant's Lint XML report (AGP's
 * `SingleArtifact.LINT_XML_REPORT`) to `izzyds.lintOut` and writes `<lintOut>.run.json`, the record of what the kit
 * applied. Only a report this invocation produced is exported (P06); one lintOut serves one module and one variant
 * (P10); the report's own file is refused (P11).
 */
@DisableCachingByDefault(because = "It exports this invocation's report; izzy-ds removes it between runs.")
abstract class IzzyDsLintReportTask : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val report: RegularFileProperty

    @get:Internal abstract val destination: Property<String>
    @get:Internal abstract val producer: Property<String>
    @get:Input abstract val module: Property<String>
    @get:Input abstract val variant: Property<String>
    @get:Input abstract val checks: ListProperty<String>
    @get:Input abstract val composeLints: Property<Boolean>
    /** The module's folder, relative to the root project's. */
    @get:Input abstract val projectDir: Property<String>
    /** Every project of the build, by build-tree path, as its folder relative to the root project's. */
    @get:Input abstract val projectFolders: MapProperty<String, String>
    /** The variant's runtime dependency graph, whose projects Lint checks with the module (`checkDependencies`). */
    @get:Input abstract val runtimeGraph: Property<ResolvedComponentResult>
    @get:Internal abstract val lintRuns: Property<IzzyDsLintRuns>

    init {
        doNotTrackState("izzy-ds deletes the export between runs and needs this invocation's report every time")
    }

    @TaskAction
    fun export() {
        val out = File(destination.get())
        val record = File(out.path + ".run.json")
        val source = report.get().asFile
        if (out.canonicalPath == source.canonicalPath) {
            throw GradleException("izzyds.lintOut is the Lint report's own file (${source.path}); name a file outside the build.")
        }
        out.delete()
        record.delete()
        val runs = lintRuns.get()
        if (!runs.reported(producer.get())) {
            throw GradleException(
                "${producer.get()} did not run in this invocation (excluded, disabled or skipped), so its report may be an " +
                    "older one: izzy-ds exports only a Lint report this invocation produced.",
            )
        }
        runs.claim(out.canonicalPath, path)?.let { other ->
            throw GradleException(
                "izzyds.lintOut serves one module and one variant: $other already exported to ${out.path} in this invocation.",
            )
        }
        out.parentFile.mkdirs()
        source.copyTo(out)
        val json = toJson(
            linkedMapOf(
                "version" to 2, "module" to module.get(), "variant" to variant.get(), "checks" to checks.get(),
                "composeLints" to composeLints.get(), "projectDir" to projectDir.get(), "dependencyDirs" to dependencyDirs(),
            ),
        )
        record.writeText("$json\n")
    }

    /** The folders of the projects in the variant's runtime graph, direct or not, but the module's own; sorted. */
    private fun dependencyDirs(): List<String> {
        val root = runtimeGraph.get()
        val folders = projectFolders.get()
        val seen = mutableSetOf(root.id)
        val queue = ArrayDeque(listOf(root))
        val dirs = sortedSetOf<String>()
        while (queue.isNotEmpty()) {
            for (dep in queue.removeFirst().dependencies.filterIsInstance<ResolvedDependencyResult>()) {
                val next = dep.selected
                if (!seen.add(next.id)) continue
                queue.add(next)
                (next.id as? ProjectComponentIdentifier)?.let { id -> folders[id.buildTreePath]?.let { dirs.add(it) } }
            }
        }
        dirs.remove(projectDir.get())
        return dirs.toList()
    }
}
