package agency.izzy.ds.detekt2

import agency.izzy.ds.rules.AnalysedFiles
import agency.izzy.ds.rules.HardcodedTextAnalyzer
import agency.izzy.ds.rules.ParseHealthAnalyzer
import agency.izzy.ds.rules.RawValueAnalyzer
import agency.izzy.ds.rules.TokenSettings
import agency.izzy.ds.rules.TokenUseAnalyzer
import agency.izzy.ds.rules.Violation
import agency.izzy.ds.rules.izzyMessage
import dev.detekt.api.Config
import dev.detekt.api.Entity
import dev.detekt.api.Finding
import dev.detekt.api.Rule
import dev.detekt.api.config
import org.jetbrains.kotlin.psi.KtFile

/**
 * The detekt 2.0.0-alpha.6 face of one rules-core analyzer: it reports each [Violation] as a finding whose message
 * carries the izzy-ds suffix. The rule id is the class's simple name (`Rule.ruleName`), so the class names are the ids.
 *
 * 2.0.0-alpha.6 builds a rule for each file it hands the rule (after the path filters, before the file-level suppression
 * check, and only for an active rule), between the listener's onProcess and onProcessComplete on the same thread, so the
 * rule marks that file as given when it is built (see [AnalysedFiles] and [AnalysedFilesListener.current]).
 */
abstract class IzzyDsRule(ruleConfig: Config, description: String) : Rule(ruleConfig, description) {
    init {
        AnalysedFilesListener.current.get()?.let { AnalysedFiles.mark(it, javaClass.simpleName) }
    }

    abstract fun analyze(file: KtFile): List<Violation>

    override fun visit(root: KtFile) {
        for (v in analyze(root)) report(Finding(Entity.from(v.element), izzyMessage(v.message, v.symbol, v.snippet)))
    }
}

class DsTokenUse(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, "A value at a design-constrained argument must be a registry token.") {
    private val registrySymbols: List<String> by config(emptyList())
    private val aliasSymbols: List<String> by config(emptyList())

    override fun analyze(file: KtFile) = TokenUseAnalyzer.analyze(file, TokenSettings(registrySymbols.toSet(), aliasSymbols.toSet()))
}

class DsRawValue(ruleConfig: Config = Config.empty) : IzzyDsRule(ruleConfig, "A raw design value must be a registry token.") {
    override fun analyze(file: KtFile) = RawValueAnalyzer.analyze(file)
}

class DsHardcodedText(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, "User-facing text must come from a string resource.") {
    override fun analyze(file: KtFile) = HardcodedTextAnalyzer.analyze(file)
}

class DsUnparsableSource(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, "A file this engine's Kotlin parser cannot read is checked by the next engine.") {
    override fun analyze(file: KtFile) = ParseHealthAnalyzer.analyze(file)
}
