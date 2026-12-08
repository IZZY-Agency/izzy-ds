package agency.izzy.ds.detekt

import agency.izzy.ds.rules.AnalysedFiles
import agency.izzy.ds.rules.HardcodedTextAnalyzer
import agency.izzy.ds.rules.ParseHealthAnalyzer
import agency.izzy.ds.rules.RawValueAnalyzer
import agency.izzy.ds.rules.RuleIds
import agency.izzy.ds.rules.TokenSettings
import agency.izzy.ds.rules.TokenUseAnalyzer
import agency.izzy.ds.rules.Violation
import agency.izzy.ds.rules.izzyMessage
import io.github.detekt.psi.absolutePath
import io.gitlab.arturbosch.detekt.api.CodeSmell
import io.gitlab.arturbosch.detekt.api.Config
import io.gitlab.arturbosch.detekt.api.Debt
import io.gitlab.arturbosch.detekt.api.Entity
import io.gitlab.arturbosch.detekt.api.Issue
import io.gitlab.arturbosch.detekt.api.Rule
import io.gitlab.arturbosch.detekt.api.Severity
import io.gitlab.arturbosch.detekt.api.config
import org.jetbrains.kotlin.psi.KtFile

/**
 * The detekt 1.23.8 face of one rules-core analyzer: it reports each [Violation] as a code smell whose message carries
 * the izzy-ds suffix, and marks every file it is given (see [AnalysedFiles]).
 */
abstract class IzzyDsRule(ruleConfig: Config, id: String, description: String) : Rule(ruleConfig) {
    override val issue = Issue(id, Severity.Style, description, Debt.FIVE_MINS)

    abstract fun analyze(file: KtFile): List<Violation>

    // Called once per file before the visit. A file-level suppression still counts as given: the stage reports it.
    override fun visitCondition(root: KtFile): Boolean {
        if (active && filters?.isIgnored(root) != true) AnalysedFiles.mark(root.absolutePath().toString(), ruleId)
        return super.visitCondition(root)
    }

    override fun visitKtFile(file: KtFile) {
        for (v in analyze(file)) report(CodeSmell(issue, Entity.from(v.element), izzyMessage(v.message, v.symbol, v.snippet)))
    }
}

class DsTokenUse(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, RuleIds.TOKEN_USE, "A value at a design-constrained argument must be a registry token.") {
    private val registrySymbols: List<String> by config(emptyList())
    private val aliasSymbols: List<String> by config(emptyList())

    override fun analyze(file: KtFile) = TokenUseAnalyzer.analyze(file, TokenSettings(registrySymbols.toSet(), aliasSymbols.toSet()))
}

class DsRawValue(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, RuleIds.RAW_VALUE, "A raw design value must be a registry token.") {
    override fun analyze(file: KtFile) = RawValueAnalyzer.analyze(file)
}

class DsHardcodedText(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, RuleIds.HARDCODED_TEXT, "User-facing text must come from a string resource.") {
    override fun analyze(file: KtFile) = HardcodedTextAnalyzer.analyze(file)
}

class DsUnparsableSource(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, RuleIds.UNPARSABLE, "A file this engine's Kotlin parser cannot read is checked by the next engine.") {
    override fun analyze(file: KtFile) = ParseHealthAnalyzer.analyze(file)
}
