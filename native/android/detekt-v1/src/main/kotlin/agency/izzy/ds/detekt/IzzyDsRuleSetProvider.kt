package agency.izzy.ds.detekt

import io.gitlab.arturbosch.detekt.api.Config
import io.gitlab.arturbosch.detekt.api.RuleSet
import io.gitlab.arturbosch.detekt.api.RuleSetProvider

/** The kit's rule set on detekt 1.23.8: `IzzyDs`, whose rule ids are the rules-core ids (SARIF `detekt.IzzyDs.<id>`). */
class IzzyDsRuleSetProvider : RuleSetProvider {
    override val ruleSetId: String = "IzzyDs"

    override fun instance(config: Config): RuleSet =
        RuleSet(ruleSetId, listOf(DsTokenUse(config), DsRawValue(config), DsHardcodedText(config), DsUnparsableSource(config)))
}
