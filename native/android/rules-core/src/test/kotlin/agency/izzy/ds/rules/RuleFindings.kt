package agency.izzy.ds.rules

import java.time.Duration
import kotlin.test.assertEquals
import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively

private val settings = TokenSettings(setOf("DsSpace.inlineMd", "DsRadius.control", "DsBorder.widthDefault"), emptySet())
private val NAMES = mapOf(RuleIds.RAW_VALUE to "raw", RuleIds.TOKEN_USE to "token", RuleIds.HARDCODED_TEXT to "text")

internal const val STROKE = "import androidx.compose.ui.graphics.drawscope.Stroke"
internal const val TEXT = "import androidx.compose.material3.Text"
internal const val CORNER = "import androidx.compose.foundation.shape.RoundedCornerShape"

/** Every rule's findings on [code] in document order: `raw 2f`, `token gap`, `text "Hello"`. */
internal fun found(code: String): List<String> {
    val file = parse(code.trimIndent())
    assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
    return assertTimeoutPreemptively<List<Violation>>(Duration.ofSeconds(10)) {
        RawValueAnalyzer.analyze(file) + TokenUseAnalyzer.analyze(file, settings) + HardcodedTextAnalyzer.analyze(file)
    }.sortedBy { it.element.textRange.startOffset }.map { NAMES.getValue(it.ruleId) + " " + it.element.text }
}

/** Each code of [rows] gives its findings; only the rows that do not are shown. */
internal fun assertEach(vararg rows: Pair<String, List<String>>) {
    val wrong = rows.map { (code, _) -> code to found(code) }.filter { it !in rows }
    assertEquals(rows.filter { (code, _) -> wrong.any { it.first == code } }, wrong)
}
