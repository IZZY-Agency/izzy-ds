package agency.izzy.ds.gradle

import org.gradle.api.DefaultTask
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

/**
 * `izzyDsLintReport<Variant>`: copies the variant's Lint XML report (AGP's `SingleArtifact.LINT_XML_REPORT`) to the
 * path izzy-ds names with `-Pizzyds.lintOut`, after `lint<Variant>`. The path is this task's output, so a new path
 * always runs it again.
 */
@DisableCachingByDefault(because = "A copy of a file in the build; nothing to gain from the cache.")
abstract class IzzyDsLintReportTask : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val report: RegularFileProperty

    @get:OutputFile
    abstract val destination: RegularFileProperty

    @TaskAction
    fun copy() {
        report.get().asFile.copyTo(destination.get().asFile, overwrite = true)
    }
}
