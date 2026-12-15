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
import agency.izzy.ds.rules.stringList
import io.github.detekt.psi.absolutePath
import io.gitlab.arturbosch.detekt.api.CodeSmell
import io.gitlab.arturbosch.detekt.api.Config
import io.gitlab.arturbosch.detekt.api.Debt
import io.gitlab.arturbosch.detekt.api.Entity
import io.gitlab.arturbosch.detekt.api.Issue
import io.gitlab.arturbosch.detekt.api.Rule
import io.gitlab.arturbosch.detekt.api.Severity
import org.jetbrains.kotlin.psi.KtFile

/**
 * The detekt 1.23.8 face of one rules-core analyzer: it reports each [Violation] as a code smell whose message carries
 * the izzy-ds suffix. It registers when detekt builds it (1.23.8 builds the rule set per file, after the listener's
 * onStart) and marks a file at the end of its own visit of it (see [AnalysedFiles]). detekt calls [visit] only when
 * `visitCondition` holds (active, not path-filtered, not kept off by a file-level suppression).
 */
abstract class IzzyDsRule(ruleConfig: Config, id: String, description: String) : Rule(ruleConfig) {
    override val issue = Issue(id, Severity.Style, description, Debt.FIVE_MINS)

    init {
        AnalysedFiles.register(id)
    }

    abstract fun analyze(file: KtFile): List<Violation>

    override fun visit(root: KtFile) {
        for (v in analyze(root)) report(CodeSmell(issue, Entity.from(v.element), izzyMessage(v.message, v.symbol, v.snippet)))
        AnalysedFiles.mark(root.absolutePath().toString(), ruleId)
    }
}

class DsTokenUse(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, RuleIds.TOKEN_USE, "A value at a design-constrained argument must be a registry token.") {
    private val registrySymbols by lazy { stringList("IzzyDs.DsTokenUse.registrySymbols", valueOrNull<Any>("registrySymbols")) }
    private val aliasSymbols by lazy { stringList("IzzyDs.DsTokenUse.aliasSymbols", valueOrNull<Any>("aliasSymbols")) }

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
