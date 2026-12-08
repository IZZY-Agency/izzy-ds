package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtProperty
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class NamesTest {
    private fun calls(file: KtFile): List<KtCallExpression> {
        val found = mutableListOf<KtCallExpression>()
        forEachCodeElement(file) { if (it is KtCallExpression) found += it }
        return found
    }

    private fun call(file: KtFile, text: String): KtCallExpression = calls(file).first { it.text.startsWith(text) }

    private fun reference(file: KtFile, name: String, nth: Int = 0): KtNameReferenceExpression {
        val found = mutableListOf<KtNameReferenceExpression>()
        forEachCodeElement(file) { if (it is KtNameReferenceExpression && it.getReferencedName() == name) found += it }
        return found[nth]
    }

    @Test
    fun `resolves a qualified callee by its qualifier and selector, never through the imports`() {
        // test input
        val file = parse(
            """
            import com.example.pdf.Heading as Text
            import androidx.compose.foundation.layout.padding as pad
            import androidx.compose.material3.ButtonDefaults as BD

            @Composable fun a(m: Modifier) {
                androidx.compose.material3.Text("Hello")
                Text("Heading")
                m.pad(gap)
                BD.buttonColors()
            }
            """.trimIndent(),
        )
        val names = Names(file)

        assertEquals(Callee("androidx.compose.material3.Text", true, Path.Static("androidx.compose.material3", true, true)),
            names.callee(call(file, "Text(\"Hello")))
        assertEquals(Callee("com.example.pdf.Heading", true, null), names.callee(call(file, "Text(\"Heading")))
        assertEquals(Callee("androidx.compose.foundation.layout.padding", true, Path.Value), names.callee(call(file, "pad(")))
        assertEquals(
            Callee("buttonColors", false, Path.Static("androidx.compose.material3.ButtonDefaults", true, false)),
            names.callee(call(file, "buttonColors(")),
        )
    }

    @Test
    fun `lets a visible same-file binding win over an API name`() {
        // test input
        val file = parse(
            """
            fun debug(Text: (String) -> Unit) = Text("debug")
            fun real() = Text("real")
            fun local() { val Modifier = Layout(); Modifier.padding(gap) }
            fun before() { Modifier.padding(gap); val Modifier = Layout() }
            """.trimIndent(),
        )
        val names = Names(file)

        assertNull(names.callee(call(file, "Text(\"debug")))
        assertEquals(Callee("Text", false, null), names.callee(call(file, "Text(\"real")))
        assertTrue(names.binding("Text", call(file, "Text(\"debug")) is KtParameter)
        assertNull(names.binding("Text", call(file, "Text(\"real")))
        assertTrue(names.binding("Modifier", reference(file, "Modifier", 0)) is KtProperty)
        assertNull(names.binding("Modifier", reference(file, "Modifier", 1)), "a local is visible only after it")
    }

    @Test
    fun `tells a receiver path rooted in a value from a package or a type`() {
        // test input
        val file = parse(
            """
            import androidx.compose.foundation.layout.WindowInsets as Insets

            class Holder(val transition: Transition) {
                fun a(state: CardState) {
                    state.transition.animateFloat()
                    this.transition.animateFloat()
                    transition.animateFloat()
                    com.example.anim.animateFloat()
                    Insets.systemBars.asPaddingValues()
                    Arrangement.Absolute.spacedBy(gap)
                }
            }
            """.trimIndent(),
        )
        val names = Names(file)
        val receiver = { text: String -> names.callee(call(file, text))?.receiver }

        assertEquals(Path.Value, receiver("animateFloat()"))
        assertEquals(listOf(Path.Value, Path.Value, Path.Value), calls(file).filter { it.text == "animateFloat()" }.take(3)
            .map { names.callee(it)?.receiver })
        // N09: capitalisation alone is no proof of a package, so `com.example.anim` is a value here.
        assertEquals(Path.Value, calls(file).filter { it.text == "animateFloat()" }[3].let { names.callee(it)?.receiver })
        assertEquals(Path.Static("androidx.compose.foundation.layout.WindowInsets.systemBars", true, false), receiver("asPaddingValues"))
        assertEquals(Path.Static("Arrangement.Absolute", false, false), receiver("spacedBy"))
    }

    @Test
    fun `N09 reads a lower-case path as a package only on evidence`() {
        // test input: the file's package, an import's package, a star import, a later upper-case segment
        val file = parse(
            """
            package com.example.app

            import androidx.compose.runtime.remember
            import kotlinx.coroutines.*

            suspend fun a() {
                com.example.app.ui.show()
                androidx.compose.runtime.key()
                kotlinx.coroutines.delay()
                androidx.compose.material3.Text()
                android.widget.Toast.makeText()
                inheritedState.snackbarHostState.showSnackbar()
                ui?.host?.showSnackbar()
                com?.example?.app?.ui?.show()
            }
            """.trimIndent(),
        )
        val names = Names(file)
        val receiver = { text: String -> names.callee(call(file, text))?.receiver }

        assertEquals(Path.Static("com.example.app.ui", true, true), receiver("show()"))
        assertEquals(Path.Static("androidx.compose.runtime", true, true), receiver("key("))
        assertEquals(Path.Static("kotlinx.coroutines", true, true), receiver("delay("))
        assertEquals(Path.Static("androidx.compose.material3", true, true), receiver("Text("))
        assertEquals(Path.Static("android.widget.Toast", true, false), receiver("makeText("))
        assertEquals(listOf(Path.Value, Path.Value), calls(file).filter { it.text == "showSnackbar()" }
            .map { names.callee(it)?.receiver })
        assertEquals(Path.Value, calls(file).filter { it.text == "show()" }[1].let { names.callee(it)?.receiver })
    }
}
