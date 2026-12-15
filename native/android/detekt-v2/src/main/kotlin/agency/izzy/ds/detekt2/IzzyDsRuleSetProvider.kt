package agency.izzy.ds.detekt2

import dev.detekt.api.RuleSet
import dev.detekt.api.RuleSetId
import dev.detekt.api.RuleSetProvider

/** The kit's rule set on detekt 2.0.0-alpha.6: `IzzyDs`, keyed by each rule's name (SARIF `detekt.IzzyDs.<id>`). */
class IzzyDsRuleSetProvider : RuleSetProvider {
    override val ruleSetId: RuleSetId = RuleSetId("IzzyDs")

    override fun instance(): RuleSet = RuleSet(ruleSetId, listOf(::DsTokenUse, ::DsRawValue, ::DsHardcodedText, ::DsUnparsableSource))
}
