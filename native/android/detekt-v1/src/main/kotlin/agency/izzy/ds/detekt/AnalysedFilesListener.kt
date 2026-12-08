package agency.izzy.ds.detekt

import agency.izzy.ds.rules.AnalysedFiles
import agency.izzy.ds.rules.NO_TARGET
import io.github.detekt.psi.absolutePath
import io.gitlab.arturbosch.detekt.api.Config
import io.gitlab.arturbosch.detekt.api.Detektion
import io.gitlab.arturbosch.detekt.api.FileProcessListener
import io.gitlab.arturbosch.detekt.api.Finding
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.resolve.BindingContext

/**
 * Writes, when detekt 1.23.8 finishes, the files every kit rule was given (see [AnalysedFiles]) to the path in
 * `IzzyDs.analysedFilesReport`. Loaded from the rules JAR by detekt's `processors` (a FileProcessListener service).
 */
class AnalysedFilesListener : FileProcessListener {
    override val id: String = "IzzyDsAnalysedFiles"
    private var target = ""

    override fun init(config: Config) {
        target = config.subConfig("IzzyDs").valueOrDefault("analysedFilesReport", "")
        check(target.isNotEmpty()) { NO_TARGET }
    }

    override fun onStart(files: List<KtFile>, bindingContext: BindingContext) = AnalysedFiles.reset()

    // Reached only when every rule returned from the file: a throwing rule ends detekt 1.23.8's run (Analyzer.runSync).
    override fun onProcessComplete(file: KtFile, findings: Map<String, List<Finding>>, bindingContext: BindingContext) =
        AnalysedFiles.finish(file.absolutePath().toString())

    override fun onFinish(files: List<KtFile>, result: Detektion, bindingContext: BindingContext) {
        val listed = AnalysedFiles.complete(files.map { it.absolutePath().toString() })
        AnalysedFiles.write(target, AnalysedFiles.report("detekt-v1", listed))
    }
}
