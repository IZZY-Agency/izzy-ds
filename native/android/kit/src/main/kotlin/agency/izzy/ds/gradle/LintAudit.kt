package agency.izzy.ds.gradle

import com.android.build.api.artifact.SingleArtifact
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import javax.xml.parsers.DocumentBuilderFactory
import org.gradle.api.DefaultTask
import org.gradle.api.GradleException
import org.gradle.api.Project
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.ListProperty
import org.gradle.api.provider.Property
import org.gradle.api.services.BuildService
import org.gradle.api.services.BuildServiceParameters
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.build.event.BuildEventsListenerRegistry
import org.gradle.tooling.events.FinishEvent
import org.gradle.tooling.events.OperationCompletionListener
import org.gradle.tooling.events.task.TaskFinishEvent
import org.gradle.tooling.events.task.TaskSuccessResult
import org.gradle.work.DisableCachingByDefault

/**
 * Lint audit mode, `-Pizzyds.lint=true` (the source stage). The four properties: `izzyds.lint`, `izzyds.lintChecks`
 * (the ids Lint is restricted to; default HardcodedText), `izzyds.lintOut` (where the variant's XML report is exported,
 * with `<lintOut>.run.json` beside it) and `izzyds.composeLints` (compose-lint-checks on Lint's classpath).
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

internal fun configureLintAudit(project: Project, audit: LintAudit, kit: KitProperties, components: Components, events: BuildEventsListenerRegistry) {
    if (audit.composeLints) project.dependencies.add("lintChecks", kit.library("compose-lint-checks"))
    components.finalizeDsl { android ->
        val lint = android.lint
        lint.baseline = null
        lint.checkOnly.clear()
        lint.checkOnly.addAll(audit.checks)
        lint.abortOnError = false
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
    val out = audit.out ?: return
    val runs = project.gradle.sharedServices.registerIfAbsent("izzyDsLintRuns", IzzyDsLintRuns::class.java) {}
    events.onTaskCompletion(runs)
    components.onVariants(components.selector().all()) { variant ->
        val name = variant.name.replaceFirstChar { it.uppercase() }
        val copy = project.tasks.register("izzyDsLintReport$name", IzzyDsLintReportTask::class.java) {
            description = "Exports the $name Lint XML report to izzyds.lintOut, with its run record."
            report.set(variant.artifacts.get(SingleArtifact.LINT_XML_REPORT))
            destination.set(out.absolutePath)
            producer.set("${project.path.removeSuffix(":")}:lintReport$name")
            module.set(project.path)
            this.variant.set(variant.name)
            checks.set(audit.checks)
            composeLints.set(audit.composeLints)
            lintRuns.set(runs)
            usesService(runs)
        }
        project.tasks.matching { it.name == "lint$name" }.configureEach { finalizedBy(copy) }
    }
}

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

/** Which tasks of this invocation finished with a result (ran, up to date or from the cache), and the claimed lintOuts. */
abstract class IzzyDsLintRuns : BuildService<BuildServiceParameters.None>, OperationCompletionListener {
    private val succeeded = ConcurrentHashMap.newKeySet<String>()
    private val claims = ConcurrentHashMap<String, String>()

    override fun onFinish(event: FinishEvent) {
        if (event is TaskFinishEvent && event.result is TaskSuccessResult) succeeded.add(event.descriptor.taskPath)
    }

    fun succeeded(path: String) = path in succeeded

    /** The task that already claimed [destination] in this invocation, or null when [task] is the first. */
    fun claim(destination: String, task: String): String? = claims.putIfAbsent(destination, task)?.takeIf { it != task }
}

/**
 * `izzyDsLintReport<Variant>`: after `lint<Variant>`, exports the variant's Lint XML report (AGP's
 * `SingleArtifact.LINT_XML_REPORT`) to `izzyds.lintOut` and writes `<lintOut>.run.json`, the record of what the kit
 * applied. Only a report this invocation produced or verified is exported (P06); one lintOut serves one module and one
 * variant (P10); the report's own file is refused (P11).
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
        if (!runs.succeeded(producer.get())) {
            throw GradleException(
                "${producer.get()} did not run in this invocation (excluded, disabled or skipped), so its report may be an " +
                    "older one: izzy-ds exports only a Lint report this invocation produced or verified up to date.",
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
                "version" to 1, "module" to module.get(), "variant" to variant.get(), "checks" to checks.get(),
                "composeLints" to composeLints.get(),
            ),
        )
        record.writeText("$json\n")
    }
}
