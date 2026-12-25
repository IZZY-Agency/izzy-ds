package agency.izzy.ds.rules

import java.time.Duration
import kotlin.test.Test
import kotlin.test.assertEquals
import org.junit.jupiter.api.Assertions.assertTimeoutPreemptively

/**
 * A name is the declaration that is visible where it stands (issue #102): a local or a member before an explicit import,
 * the import before the file's own top level, and that before a star import. All inputs are test inputs.
 */
class ScopeTest {
    private val settings = TokenSettings(setOf("DsSpace.inlineMd", "DsRadius.control", "DsBorder.widthDefault"), emptySet())

    /** Every rule's findings on [code] in document order: `raw 2f`, `token gap`, `text "Hello"`. */
    private fun found(code: String): List<String> {
        val file = parse(code.trimIndent())
        assertEquals(emptyList(), ParseHealthAnalyzer.analyze(file).map { it.message }, "the fixture must parse")
        return assertTimeoutPreemptively<List<Violation>>(Duration.ofSeconds(10)) {
            RawValueAnalyzer.analyze(file) + TokenUseAnalyzer.analyze(file, settings) + HardcodedTextAnalyzer.analyze(file)
        }.sortedBy { it.element.textRange.startOffset }.map { NAMES.getValue(it.ruleId) + " " + it.element.text }
    }

    private fun assertEach(vararg rows: Pair<String, List<String>>) =
        assertEquals(rows.toList(), rows.map { (code, _) -> code to found(code) })

    // --- values ---

    @Test
    fun `a value in one function says nothing about its name in another`() = assertEach(
        "fun A(gap: Dp) = Modifier.padding(gap)\nfun B() { val gap = brandGap()\nModifier.size(gap) }" to listOf("token gap"),
        "fun A() { val gap = DsSpace.inlineMd\nModifier.padding(gap) }\nfun B() { val gap = brandGap()\nModifier.size(gap) }" to
            listOf("token gap"),
        "fun A(gap: Dp) = Modifier.padding(gap)\nclass Panel { var gap = 0 }" to emptyList(),
        "fun A(gap: Dp) = Modifier.padding(gap)\nfun gap() = brandGap()" to emptyList(),
        // Read where it is unknown, it is still found.
        "fun A(gap: Dp) {}\nfun B() { val gap = brandGap()\nModifier.padding(gap) }" to listOf("token gap"),
        "fun A(gap: Dp) {}\nfun B() = Modifier.padding(gap)" to listOf("token gap"),
        "class Panel { val gap = brandGap()\nfun a(gap: Dp) = Modifier.padding(gap)\nfun b() = Modifier.size(gap) }" to listOf("token gap"),
        "class Panel(gap: Dp) { val gap = brandGap(gap)\nfun a() = Modifier.padding(this.gap) }" to listOf("token this.gap"),
    )

    @Test
    fun `an imported token is one beside a declaration of its name elsewhere`() = assertEach(
        "import com.example.ds.DsSpace.inlineMd\nfun A() = Modifier.padding(inlineMd)\nfun B(inlineMd: Dp) {}\nfun C() { val inlineMd = brandGap() }" to
            emptyList(),
        "import com.example.ds.DsSpace.inlineMd\nfun A() { val inlineMd = brandGap()\nModifier.padding(inlineMd) }" to listOf("token inlineMd"),
        "import com.example.ds.DsSpace.inlineMd\nval inlineMd = brandGap()\nfun A() = Modifier.padding(inlineMd)" to emptyList(),
    )

    @Test
    fun `a color says nothing about its name in another function`() = assertEach(
        "fun a(tint: Color) = tint.copy(0.5f)\nfun b(tint: Tint) = tint.copy(2)" to listOf("raw 0.5f"),
        "fun b(tint: Tint) = tint.copy(2)\nfun c(accent: Color) = accent" to emptyList(),
    )

    @Test
    fun `an import that names a declaration of the file reads that declaration`() = assertEach(
        "package com.example.card\nimport com.example.card.Card.gap\nobject Card { val gap = DsSpace.inlineMd }\nfun a() = Modifier.padding(gap)" to
            emptyList(),
        "package com.example.card\nimport com.example.card.Card.gap\nobject Card { val gap = brandGap() }\nfun a() = Modifier.padding(gap)" to
            listOf("token gap"),
    )

    // --- functions and classes ---

    @Test
    fun `a local or a member function is called before the import of its name`() = assertEach(
        "$STROKE\nfun preview() { fun Stroke(width: Float) = width\nStroke(width = 2f) }" to emptyList(),
        "$STROKE\nclass Panel { fun Stroke(width: Float) = width\nfun a() = Stroke(width = 2f) }" to emptyList(),
        "$TEXT\nfun a() { fun Text(text: String) = text\nText(\"Mine\") }" to emptyList(),
        "$CORNER\nfun a() { fun RoundedCornerShape(percent: Int) = percent\nRoundedCornerShape(50) }" to emptyList(),
        // The same name out of its scope is Compose's.
        "$STROKE\nfun preview() { fun Stroke(width: Float) = width }\nfun a() = Stroke(width = 2f)" to listOf("raw 2f"),
        "$STROKE\nfun preview() { Stroke(width = 2f)\nfun Stroke(width: Float) = width }" to listOf("raw 2f"),
        "$STROKE\nclass Panel { fun Stroke(width: Float) = width }\nfun a() = Stroke(width = 2f)" to listOf("raw 2f"),
        "$STROKE\nclass Panel { fun Stroke(width: Float) = width\nclass Inside { fun a() = Stroke(width = 2f) } }" to listOf("raw 2f"),
        "$TEXT\nfun a() { fun Text(text: String) = text }\n@Composable fun b() = Text(\"Hello\")" to listOf("text \"Hello\""),
        // So is a call the local one does not take.
        "$STROKE\nfun preview() { fun Stroke(name: String) = name\nStroke(width = 2f) }" to listOf("raw 2f"),
        "$STROKE\nfun preview() { fun Stroke(width: String) = width\nStroke(2f) }" to listOf("raw 2f"),
        "$STROKE\nfun preview() { fun Stroke(width: Float, cap: Int) = width\nStroke(2f) }" to listOf("raw 2f"),
    )

    @Test
    fun `an explicit import is called before a top-level function, and that before a star import`() = assertEach(
        "$STROKE\nfun Stroke(width: Float) = width\nfun a() = Stroke(width = 2f)" to listOf("raw 2f"),
        "$TEXT\nfun Text(text: String) = text\nfun a() = Text(\"Hello\")" to listOf("text \"Hello\""),
        "import androidx.compose.material3.*\nfun Text(text: String) = text\nfun a() = Text(\"Hello\")" to emptyList(),
        "fun Text(text: String) = text\nfun a() = Text(\"Hello\")" to emptyList(),
        "class Text(val text: String)\nfun a() = Text(\"Hello\")" to emptyList(),
        "import androidx.compose.material3.*\nfun Text(id: Int) = id\nfun a() = Text(\"Hello\")" to listOf("text \"Hello\""),
        // A star import is Compose's where a local of another function has the name.
        "import androidx.compose.ui.graphics.drawscope.*\nfun b() { fun Stroke(width: Float) = width }\nfun a() = Stroke(width = 2f)" to
            listOf("raw 2f"),
    )

    @Test
    fun `a value constructor and an animation of the file's own are not Compose's`() = assertEach(
        "fun tween(durationMillis: Int) = durationMillis\nfun a() = tween(300)" to emptyList(),
        "import androidx.compose.animation.core.tween\nfun a() = tween(300)" to listOf("raw 300"),
        "class Outer { class Dp(val v: Float)\nfun a() = Dp(4f) }\nfun b() = Dp(4f)" to listOf("raw Dp(4f)"),
        "import androidx.compose.ui.graphics.Color\nclass Paint { object Color { val Red = brandRed() }\nfun b() = Color.Red }\nfun a() = Color.Red" to
            listOf("raw Color.Red"),
    )

    @Test
    fun `an object of the file is not Compose's Modifier`() = assertEach(
        "object Modifier { fun padding(value: Int) = value }\nfun a() = Modifier.padding(brandGap())" to emptyList(),
        "import androidx.compose.ui.Modifier\nclass Panel { object Modifier }\nfun a() = Modifier.padding(brandGap())" to listOf("token brandGap()"),
    )

    @Test
    fun `a remember of the file's own is an unknown value`() = assertEach(
        "fun <T> remember(block: () -> T): List<T> = listOf(block())\nfun a() = Modifier.padding(remember { DsSpace.inlineMd })" to
            listOf("token remember { DsSpace.inlineMd }"),
        "import androidx.compose.runtime.remember\nfun a() = Modifier.padding(remember { DsSpace.inlineMd })" to emptyList(),
    )

    @Test
    fun `a member named like a scope function is not Kotlin's`() = assertEach(
        """
        class Panel {
            fun also(block: SemanticsPropertyReceiver.() -> Unit) {}
            fun a() = Modifier.semantics { also { paneTitle = "Mine" } }
        }
        """ to emptyList(),
        "class Panel { fun also(block: () -> Unit) {} }\nfun a() = Modifier.semantics { also { paneTitle = \"Hello\" } }" to listOf("text \"Hello\""),
        // A parameter named like a function of Kotlin's cannot be called.
        "$STROKE\nfun a(max: Float) = Stroke(width = max(max, 1f))" to emptyList(),
    )

    // --- where a declaration is visible ---

    @Test
    fun `a parameter that cannot be called hides no function`() = assertEach(
        "$TEXT\n@Composable fun Label(Text: String) { Text(\"Hello\") }" to listOf("text \"Hello\""),
        "$TEXT\n@Composable fun Label(Text: (String) -> Unit) { Text(\"Mine\") }" to emptyList(),
        "$TEXT\n@Composable fun Label(Text: Writer) { Text(\"Mine\") }" to emptyList(),
        "$TEXT\noperator fun String.invoke(more: String) = this\nfun a(Text: String) { Text(\"Mine\") }" to emptyList(),
        "$TEXT\n@Composable fun Label() { val Text = \"title\"\nText(\"Hello\") }" to listOf("text \"Hello\""),
    )

    @Test
    fun `a plain constructor parameter ends where a member's body begins`() = assertEach(
        "$TEXT\nclass Card(Text: (String) -> Unit) { fun body() { Text(\"Hello\") } }" to listOf("text \"Hello\""),
        "$TEXT\nclass Card(Text: (String) -> Unit) { val title get() = Text(\"Hello\") }" to listOf("text \"Hello\""),
        "$TEXT\nclass Card(Text: (String) -> Unit) { init { Text(\"Mine\") }\nval title = Text(\"Mine\") }" to emptyList(),
        "$TEXT\nclass Card(val Text: (String) -> Unit) { fun body() { Text(\"Mine\") } }" to emptyList(),
        // Handed to a supertype it can be a member of that one, which the file does not say.
        "$TEXT\nclass Card(Text: (String) -> Unit) : Panel(Text) { fun body() { Text(\"Mine\") } }" to emptyList(),
        "class Card(gap: Dp) : Panel(gap) { fun body() = Modifier.padding(gap) }" to emptyList(),
    )

    @Test
    fun `a nested class does not see the members of the class around it`() = assertEach(
        "$TEXT\nclass Outer { val Text: (String) -> Unit = {}\nclass Nested { fun a() { Text(\"Hello\") } } }" to listOf("text \"Hello\""),
        "$TEXT\nclass Outer { val Text: (String) -> Unit = {}\ncompanion object { fun a() { Text(\"Hello\") } } }" to listOf("text \"Hello\""),
        "$TEXT\nclass Outer { val Text: (String) -> Unit = {}\ninner class Nested { fun a() { Text(\"Mine\") } } }" to emptyList(),
        "$TEXT\nclass Outer { val Text: (String) -> Unit = {}\nval on = object : Click { override fun a() { Text(\"Mine\") } } }" to emptyList(),
        "$TEXT\nobject Outer { val Text: (String) -> Unit = {}\nclass Nested { fun a() { Text(\"Mine\") } } }" to emptyList(),
        "$TEXT\nclass Outer { companion object { val Text: (String) -> Unit = {} }\nclass Nested { fun a() { Text(\"Mine\") } } }" to emptyList(),
        "$TEXT\nsealed class Cut { val Text: (String) -> Unit = {}\nclass Nested : Cut() { fun a() { Text(\"Mine\") } } }" to emptyList(),
    )

    @Test
    fun `a loop's variable is visible in its body alone`() = assertEach(
        "$TEXT\nfun a(all: List<Writer>) { for ((Text, n) in all) { Text(\"Mine\") }\nText(\"Hello\") }" to listOf("text \"Hello\""),
        "$TEXT\nfun a() { for (Text in listOf(Text(\"Hello\"))) { Text(\"Mine\") } }" to listOf("text \"Hello\""),
        "$TEXT\nfun a() { for ((Text, n) in listOf(Text(\"Hello\"))) Text(\"Mine\") }" to listOf("text \"Hello\""),
    )

    @Test
    fun `a local set inside semantics is no semantics property`() = assertEach(
        "fun a() { var paneTitle = \"\"\nModifier.semantics { paneTitle = \"Mine\" } }" to emptyList(),
        "fun b() { var paneTitle = \"\" }\nfun a() = Modifier.semantics { paneTitle = \"Hello\" }" to listOf("text \"Hello\""),
        "class Panel { var paneTitle = \"\"\nfun a() = Modifier.semantics { paneTitle = \"Hello\" } }" to listOf("text \"Hello\""),
        "fun a() { var paneTitle = \"\"\nModifier.semantics { this.paneTitle = \"Hello\" } }" to listOf("text \"Hello\""),
    )

    @Test
    fun `a value is found wherever Kotlin sees it`() = VISIBLE.forEach { code ->
        // A value of the name that nothing here reads: it would decide where a name is not found in its scope.
        assertEquals(emptyList(), found("$code\nfun other() { val gap = brandGap() }"), code)
    }

    @Test
    fun `many scopes of one name are searched once each`() {
        val functions = (0 until 4_000).joinToString("\n") {
            "fun f$it(gap: Dp) { Modifier.padding(gap)\nrun { val gap = DsSpace.inlineMd\nfun Stroke(w: Float) = w\nStroke(2f)\nModifier.size(gap) } }"
        }
        assertEquals(emptyList(), found("$STROKE\n$functions"))
    }

    @Test
    fun `a name that no scope explains is not searched among all of its name each time`() {
        val functions = (0 until 4_000).joinToString("\n") {
            "fun f$it() { Modifier.padding(gap)\nStroke(2f)\nval gap = DsSpace.inlineMd\nfun Stroke(w: Float) = w }"
        }
        assertEquals(4_000, found("$STROKE\nclass Panel { val gap = brandGap() }\n$functions").count { it == "token gap" })
    }

    private companion object {
        /** Each reads `gap`, a parameter or a token, in a place of its own. */
        val VISIBLE = listOf(
            "fun a(gap: Dp, b: Any = Modifier.padding(gap)) {}",
            "val f = fun(gap: Dp) = Modifier.padding(gap)",
            "val f = { gap: Dp -> Modifier.padding(gap) }",
            "val f = { (gap, n): Pair<Dp, Int> -> Modifier.padding(gap) }",
            "fun a() { fun b(gap: Dp) { listOf(1).forEach { Modifier.padding(gap) } } }",
            "fun a() { val (gap, n) = DsSpace.inlineMd\nif (n) { Modifier.padding(gap) } }",
            "fun a(all: List<Dp>) { for (gap in all) Modifier.padding(gap) }",
            "fun a(all: List<Pair<Dp, Dp>>) { for ((gap, n) in all) { Modifier.padding(gap) } }",
            "fun a() { when (val gap = DsSpace.inlineMd) { else -> Modifier.padding(gap) } }",
            "fun a() { val gap by remember { mutableStateOf(DsSpace.inlineMd) } }",
            "fun a() { val gap = DsSpace.inlineMd\nval on = object : Click { override fun go() { Modifier.padding(gap) } } }",
            "fun a() { val gap = DsSpace.inlineMd\nclass Inside { val m = Modifier.padding(gap) } }",
            "class A(gap: Dp) { val m = Modifier.padding(gap)\ninit { Modifier.size(gap) } }",
            "class A(gap: Dp) { val m by lazy { Modifier.padding(gap) } }",
            "class A(gap: Dp) : B(Modifier.padding(gap))",
            "class A(gap: Dp, val m: Modifier = Modifier.padding(gap))",
            "class A(val gap: Dp) { fun a() = Modifier.padding(gap)\ninner class B { fun a() = Modifier.padding(gap) } }",
            "class A { constructor(gap: Dp) : this(Modifier.padding(gap)) { Modifier.size(gap) } }",
            "class A { var m: Dp = DsSpace.inlineMd\nset(gap) { Modifier.padding(gap) } }",
            "class A { fun a() = Modifier.padding(gap)\nval gap = DsSpace.inlineMd }",
            "class A(val m: Modifier = Modifier.padding(gap)) { companion object { val gap = DsSpace.inlineMd } }",
            "class A { companion object { val gap = DsSpace.inlineMd }\nclass B { fun a() = Modifier.padding(gap) } }",
            "object A { val gap = DsSpace.inlineMd\nclass B { fun a() = Modifier.padding(gap) } }",
            "enum class A(val gap: Dp) { ONE(DsSpace.inlineMd) { override fun a() = Modifier.padding(gap) }; abstract fun a(): Any }",
            "interface A { val gap: Dp get() = DsSpace.inlineMd\nfun a() = Modifier.padding(gap) }",
            // What a supertype or a lambda's receiver gives, when every member of the name in the file is one.
            "open class Base { val gap = DsSpace.inlineMd }\nclass A : Base() { fun a() = Modifier.padding(gap) }",
            "open class Base(val gap: Dp)\nclass A : Base(x) { fun a() = Modifier.padding(gap) }",
            "open class Base { val gap = DsSpace.inlineMd }\nclass A : Base() { fun a() = Modifier.padding(this.gap) }",
            "class Style(val gap: Dp)\nfun a(style: Style) = with(style) { Modifier.padding(gap) }",
            "class Style(val gap: Dp)\nfun Style.a() = Modifier.padding(gap)",
            "sealed class Cut(val gap: Dp) { class One : Cut(x) { fun a() = Modifier.padding(gap) } }",
            "val gap = DsSpace.inlineMd\nfun a() = Modifier.padding(gap)",
        )
        val NAMES = mapOf(RuleIds.RAW_VALUE to "raw", RuleIds.TOKEN_USE to "token", RuleIds.HARDCODED_TEXT to "text")
        const val STROKE = "import androidx.compose.ui.graphics.drawscope.Stroke"
        const val TEXT = "import androidx.compose.material3.Text"
        const val CORNER = "import androidx.compose.foundation.shape.RoundedCornerShape"
    }
}
