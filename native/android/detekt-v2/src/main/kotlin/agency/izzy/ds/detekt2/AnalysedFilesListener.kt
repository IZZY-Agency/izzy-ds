package agency.izzy.ds.detekt2

import agency.izzy.ds.rules.AnalysedFiles
import agency.izzy.ds.rules.NO_TARGET
import dev.detekt.api.Config
import dev.detekt.api.Detektion
import dev.detekt.api.FileProcessListener
import dev.detekt.api.Issue
import dev.detekt.api.SetupContext
import org.jetbrains.kotlin.psi.KtFile

/**
 * Writes, when detekt 2.0.0-alpha.6 finishes, the files every kit rule was given (see [AnalysedFiles]) to the path in
 * `IzzyDs.analysedFilesReport`. Loaded from the rules JAR by detekt's `processors` (a FileProcessListener service).
 * While a file is analysed, [current] holds its path on the analysing thread, for the rules built for it.
 */
class AnalysedFilesListener : FileProcessListener {
    override val id: String = "IzzyDsAnalysedFiles"
    private var target = ""

    override fun init(context: SetupContext) = configure(context.config)

    fun configure(config: Config) {
        target = config.subConfig("IzzyDs").valueOrDefault("analysedFilesReport", "")
        check(target.isNotEmpty()) { NO_TARGET }
    }

    override fun onStart(files: List<KtFile>) = AnalysedFiles.reset()

    override fun onProcess(file: KtFile) = current.set(file.virtualFilePath)

    // Reached only when every rule returned from the file: a throwing rule ends detekt 2.0.0-alpha.6's run (Analyzer.runSync).
    override fun onProcessComplete(file: KtFile, issues: List<Issue>) {
        current.remove()
        AnalysedFiles.finish(file.virtualFilePath)
    }

    override fun onFinish(files: List<KtFile>, result: Detektion): Detektion {
        AnalysedFiles.write(target, AnalysedFiles.report("detekt-v2", AnalysedFiles.complete(files.map { it.virtualFilePath })))
        return result
    }

    companion object {
        val current = ThreadLocal<String?>()
    }
}
