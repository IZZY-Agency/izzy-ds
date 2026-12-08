package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.psi.KtFile

/**
 * `DsUnparsableSource`: one violation, at the first syntax error, for a file this engine's parser cannot read.
 * The adapter re-checks such a file with the next engine instead of treating the other rules' silence as a pass.
 */
object ParseHealthAnalyzer {
    fun analyze(file: KtFile): List<Violation> {
        val error = firstErrorElement(file) ?: return emptyList()
        return listOf(Violation.at(RuleIds.UNPARSABLE, error, unparsableMessage(error.errorDescription)))
    }
}
