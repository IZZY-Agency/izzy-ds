package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtPsiFactory
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * The syntax pre-check every analyzer runs first walks the tree without recursion, so deep input cannot overflow it.
 * The files are non-physical (`KtPsiFactory.createFile`), where IntelliJ's own tree search recurses.
 */
class DeepInputTest {
    // test input: a left-associated sum many thousands of terms long, so its tree is that deep
    private val sum = "val total = " + List(20_000) { "a" }.joinToString(" + ")

    private fun nonPhysical(code: String): KtFile = KtPsiFactory(parse("val x = 1").project).createFile("Deep.kt", code)

    @Test
    fun `N21 reads a deep file with no syntax error`() {
        val file = nonPhysical("fun f(a: Int) {\n    $sum\n}\n")

        assertNull(firstErrorElement(file))
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file))
        assertEquals(emptyList(), RawValueAnalyzer.analyze(file))
        assertEquals(emptyList(), HardcodedTextAnalyzer.analyze(file))
        assertEquals(emptyList(), TokenUseAnalyzer.analyze(file, TokenSettings(emptySet(), emptySet())))
    }

    @Test
    fun `N21 finds a syntax error after a deep expression`() {
        val file = nonPhysical("fun f(a: Int) {\n    $sum\n}\nfun g( {\n")

        val error = assertNotNull(firstErrorElement(file))
        assertEquals(true, error.textRange.startOffset > file.text.indexOf("fun g("))
        assertEquals(error, ParseHealthAnalyzer.analyze(file).single().element)
        assertEquals(emptyList(), RawValueAnalyzer.analyze(file))
        assertEquals(emptyList(), HardcodedTextAnalyzer.analyze(file))
    }
}
