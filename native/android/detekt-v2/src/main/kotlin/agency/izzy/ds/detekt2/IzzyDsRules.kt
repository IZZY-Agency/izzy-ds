package agency.izzy.ds.detekt2

import agency.izzy.ds.rules.AnalysedFiles
import agency.izzy.ds.rules.HardcodedTextAnalyzer
import agency.izzy.ds.rules.ParseHealthAnalyzer
import agency.izzy.ds.rules.RawValueAnalyzer
import agency.izzy.ds.rules.TokenSettings
import agency.izzy.ds.rules.TokenUseAnalyzer
import agency.izzy.ds.rules.Violation
import agency.izzy.ds.rules.izzyMessage
import agency.izzy.ds.rules.stringList
import dev.detekt.api.Config
import dev.detekt.api.Entity
import dev.detekt.api.Finding
import dev.detekt.api.Rule
import org.jetbrains.kotlin.psi.KtFile

/**
 * The detekt 2.0.0-alpha.6 face of one rules-core analyzer: it reports each [Violation] as a finding whose message
 * carries the izzy-ds suffix. The rule id is the class's simple name (`Rule.ruleName`), so the class names are the ids
 * ([markAs] stands in for it only in tests). It registers when detekt builds it (2.0.0-alpha.6 builds each rule once for
 * its metadata before the listener's onStart, which does not count, and again for each file it hands the rule) and marks
 * a file at the end of its own visit of it (see [AnalysedFiles]). detekt visits only after its path filters and its
 * file-level suppression check, so a rule kept off a file never marks it.
 */
abstract class IzzyDsRule(ruleConfig: Config, description: String, markAs: String? = null) : Rule(ruleConfig, description) {
    private val kitId: String = markAs ?: javaClass.simpleName

    init {
        AnalysedFiles.register(kitId)
    }

    abstract fun analyze(file: KtFile): List<Violation>

    override fun visit(root: KtFile) {
        for (v in analyze(root)) report(Finding(Entity.from(v.element), izzyMessage(v.message, v.symbol, v.snippet)))
        AnalysedFiles.mark(root.virtualFilePath, kitId)
    }
}

class DsTokenUse(ruleConfig: Config = Config.empty) :
    IzzyDsRule(ruleConfig, "A value at a design-constrained argument must be a registry token.") {
    private val registrySymbols by lazy { stringList("IzzyDs.DsTokenUse.registrySymbols", config.valueOrNull<Any>("registrySymbols")) }
    private val aliasSymbols by lazy { stringList("IzzyDs.DsTokenUse.aliasSymbols", config.valueOrNull<Any>("aliasSymbols")) }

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
