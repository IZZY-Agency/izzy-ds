package agency.izzy.ds.rules

import kotlin.test.Test
import kotlin.test.assertEquals

/** `DsHardcodedText` reads names as Kotlin resolves them: through imports, qualifiers and same-file bindings. */
class HardcodedTextResolutionTest {
    private fun flagged(vararg files: String): List<String> = files.flatMap { code ->
        val file = parse(code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        HardcodedTextAnalyzer.analyze(file).map { it.element.text }
    }

    @Test
    fun `R07 leaves an animation label on a value path or an alias and judges a foreign import`() {
        // test input: three files, since each import changes what the bare name means
        val found = flagged(
            """
            import androidx.compose.animation.core.animateFloat
            import androidx.compose.runtime.getValue

            @Composable
            fun A(state: CardState) {
                val scale by state.transition.animateFloat(label = "scale") { 1f }
            }
            """,
            """
            import androidx.compose.animation.core.animateFloat as floatAnimation
            import androidx.compose.runtime.getValue

            @Composable
            fun B(transition: Transition<Boolean>) {
                val scale by transition.floatAnimation(label = "scale") { 1f }
            }
            """,
            """
            import com.example.charts.animateFloat

            fun C(chart: Chart) = chart.animateFloat(label = "Revenue")
            """,
        )

        assertEquals(listOf("\"Revenue\""), found)
    }

    @Test
    fun `R08 stops append at a nested buildString and reads the annotated builder through an alias`() {
        // test input
        val found = flagged(
            """
            fun a() = buildAnnotatedString { Log.d("Trace", buildString { append("debug") }) }
            """,
            """
            import androidx.compose.ui.text.buildAnnotatedString as annotated

            fun b() = annotated { append("Hello") }
            """,
        )

        assertEquals(listOf("\"Hello\""), found)
    }

    @Test
    fun `R09 leaves a preview under an import alias alone`() {
        // test input
        val found = flagged(
            """
            import androidx.compose.ui.tooling.preview.Preview as P

            @P @Composable fun Sample() { Text("Sample") }
            @Composable fun Real() { Text("Real") }
            """,
        )

        assertEquals(listOf("\"Real\""), found)
    }

    @Test
    fun `R10 judges showSnackbar on an implicit receiver and makeText imported under an alias`() {
        // test input
        val found = flagged(
            """
            import android.widget.Toast
            import android.widget.Toast.makeText as toast

            suspend fun SnackbarHostState.showSaved() = showSnackbar("Saved")
            fun copied(ctx: Context) = toast(ctx, "Copied", Toast.LENGTH_SHORT)
            """,
        )

        assertEquals(listOf("\"Saved\"", "\"Copied\""), found)
    }

    @Test
    fun `R11 follows semantics through receiverless lambdas, stops at a local, and reads an alias`() {
        // test input
        val found = flagged(
            """
            fun a(selection: Item?) = Modifier.semantics { selection?.let { paneTitle = "Menu" } }
            fun b() = Modifier.semantics { var paneTitle = ""; paneTitle = "debug" }
            fun c(items: List<Item>) = Modifier.semantics { items.also { this.stateDescription = "Ready" } }
            fun d(sb: Settings) = Modifier.semantics { sb.apply { paneTitle = "Settings" } }
            """,
            """
            import androidx.compose.ui.semantics.semantics as sem

            fun e() = Modifier.sem { contentDescription = "Card" }
            """,
        )

        assertEquals(listOf("\"Menu\"", "\"Ready\"", "\"Card\""), found)
    }

    @Test
    fun `R16 classifies a qualified text call by its qualifier, not by an import of its name`() {
        // test input
        val found = flagged(
            """
            import com.example.pdf.Heading as Text

            @Composable fun a() {
                androidx.compose.material3.Text("Hello")
                Text("Heading")
            }
            """,
        )

        assertEquals(listOf("\"Hello\""), found)
    }

    @Test
    fun `R18 lets a same-file binding named Text win over Compose's`() {
        // test input
        val found = flagged(
            """
            fun debug(Text: (String) -> Unit) = Text("debug")
            @Composable fun Real() = Text("Real")
            """,
        )

        assertEquals(listOf("\"Real\""), found)
    }

    @Test
    fun `N09 reads a lower-case receiver as a value unless a package is in evidence`() {
        // test input: values declared in another file of the package, a safe chain, and Compose's own names
        val found = flagged(
            """
            package com.example.app

            import androidx.compose.animation.core.animateFloat
            import androidx.compose.runtime.getValue

            suspend fun a() = inheritedState.snackbarHostState.showSnackbar("Saved")
            suspend fun b() = ui?.host?.showSnackbar("Undone")

            @Composable
            fun C() {
                val scale by inheritedTransition.animateFloat(label = "scale") { 1f }
                androidx.compose.material3.Text("Hello")
            }
            """,
        )

        assertEquals(listOf("\"Saved\"", "\"Undone\"", "\"Hello\""), found)
    }
}
