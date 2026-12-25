package agency.izzy.ds.rules

import kotlin.test.Test

/**
 * What the text of one file makes certain about a name, and what it does not (issue #102): where a type would decide, no
 * rule guesses. All inputs are test inputs.
 */
class UncertainNameTest {
    @Test
    fun `a default value sees the parameters before it only`() = assertEach(
        "$GAP\nclass Panel(val modifier: Modifier = Modifier.padding(gap), val gap: Dp = Dp.Unspecified)" to listOf("token gap"),
        "$GAP\nclass Panel(modifier: Modifier = Modifier.padding(gap), gap: Dp = Dp.Unspecified)" to listOf("token gap"),
        "$GAP\nfun panel(modifier: Modifier = Modifier.padding(gap), gap: Dp = Dp.Unspecified) {}" to listOf("token gap"),
        "$GAP\nclass Panel { constructor(modifier: Modifier = Modifier.padding(gap), gap: Dp) }" to listOf("token gap"),
        "$GAP\nclass Panel(val gap: Dp, val modifier: Modifier = Modifier.padding(gap))" to emptyList(),
        "$GAP\nfun panel(gap: Dp, modifier: Modifier = Modifier.padding(gap)) {}" to emptyList(),
        // The initializers see every parameter, a lambda in them too; so does a function's body.
        "$GAP\nclass Panel(val n: Int = 0, val gap: Dp) { val m = Modifier.padding(gap)\nval l = with(n) { Modifier.size(gap) } }" to emptyList(),
        "$GAP\nfun panel(n: Int = 0, gap: Dp) = with(n) { Modifier.padding(gap) }" to emptyList(),
    )

    @Test
    fun `a plain constructor parameter ends with the construction, under a supertype too`() = assertEach(
        "$BASE\nclass Panel(gap: Dp) : Base() {\nval gap get() = configuredGap()\nfun build() = Modifier.padding(gap) }" to listOf("token gap"),
        "$BASE\nclass Panel(gap: Dp) : Base() {\nval gap get() = DsSpace.inlineMd\nfun build() = Modifier.padding(gap) }" to emptyList(),
        // Only the supertype can have given it: not certain, so it passes as before.
        "$BASE\nclass Panel(gap: Dp) : Base(gap) { fun build() = Modifier.padding(gap) }" to emptyList(),
        "$BASE\nclass Panel(gap: Dp) : Base(gap) { fun build() = Modifier.padding(this.gap) }" to emptyList(),
        "$BASE\nclass Panel(gap: Dp) { fun build() = Modifier.padding(gap) }" to listOf("token gap"),
    )

    @Test
    fun `a member read where another receiver can have the name is not certain`() = assertEach(
        "$STYLE\nclass Panel(val gap: Dp) { fun build(style: Style) = with(style) { Modifier.padding(this.gap) } }" to listOf("token this.gap"),
        "$STYLE\nclass Panel(val gap: Dp) { fun build(style: Style) = with(style) { Modifier.padding(gap) } }" to listOf("token gap"),
        "$STYLE\nclass Panel(val gap: Dp) { fun Style.build() = Modifier.padding(gap) }" to listOf("token gap"),
        "$STYLE\nclass Panel(val gap: Dp) { fun build() = object : Style() { fun a() = Modifier.padding(gap) } }" to listOf("token gap"),
        "$STYLE\nclass Panel(val gap: Dp) { fun build() = object : Style() { fun a() = Modifier.padding(this.gap) } }" to listOf("token this.gap"),
        // The class's own body, outside every lambda, is certain.
        "$STYLE\nclass Panel(val gap: Dp) { fun build() = Modifier.padding(gap).size(this.gap) }" to emptyList(),
        "$STYLE\nclass Panel(val gap: Dp) : Base() { fun build() = Modifier.padding(gap).size(this.gap) }" to emptyList(),
        "$STYLE\nfun make(style: Style) = with(style) { object { val gap = DsSpace.inlineMd\nfun a() = Modifier.padding(gap) } }" to emptyList(),
        // So is a parameter, a local and a lambda's own parameter, in any lambda.
        "$STYLE\nfun build(style: Style, gap: Dp) = with(style) { Modifier.padding(gap) }" to emptyList(),
        "$STYLE\nfun build(style: Style) { val gap = DsSpace.inlineMd\nwith(style) { Modifier.padding(gap) } }" to emptyList(),
        "$STYLE\nfun build(all: List<Dp>) = all.forEach { gap -> Modifier.padding(gap) }" to emptyList(),
        // Every property of the name in the file is allowed: it passes, whichever is read.
        "class Style(val gap: Dp)\nclass Panel(val gap: Dp) { fun build(style: Style) = with(style) { Modifier.padding(gap).size(this.gap) } }" to emptyList(),
    )

    @Test
    fun `a trailing lambda is taken by a last parameter that can be a function`() = assertEach(
        "$REMEMBER\nfun demo(gap: Dp): Modifier { fun remember(vararg keys: Int) = keys.size\nreturn Modifier.padding(remember(1) { gap }) }" to
            emptyList(),
        "$REMEMBER\nfun demo(gap: Dp): Modifier { fun remember(key: Int) = key\nreturn Modifier.padding(remember { gap }) }" to emptyList(),
        "$REMEMBER\nfun demo(gap: Dp): Modifier { fun remember(block: () -> Dp) = block()\nreturn Modifier.padding(remember({ gap }) { gap }) }" to
            emptyList(),
        "$REMEMBER\nfun demo(gap: Dp): Modifier { fun remember(block: () -> Dp) = block()\nreturn Modifier.padding(remember { gap }) }" to
            listOf("token remember { gap }"),
        "$REMEMBER\nfun demo(gap: Dp): Modifier { fun remember(vararg keys: Int, block: (() -> Dp)?) = gap\nreturn Modifier.padding(remember(1, 2) { gap }) }" to
            listOf("token remember(1, 2) { gap }"),
        // Whether these can take the call is in a type: as before for a value, and no sink of Compose's.
        "$REMEMBER\nfun demo(gap: Dp): Modifier { fun remember(block: Slot) = gap\nreturn Modifier.padding(remember { gap }) }" to emptyList(),
        "$REMEMBER\nfun demo(gap: Dp, n: Key): Modifier { fun remember(key: Int, block: () -> Dp) = gap\nreturn Modifier.padding(remember(n) { gap }) }" to
            emptyList(),
        "$TEXT\nfun demo() { fun Text(tag: String, content: Slot) = tag\nText(\"debug\") { } }" to emptyList(),
    )

    @Test
    fun `an argument is taken by one parameter only`() = assertEach(
        "$TEXT\nfun demo() { fun Text(text: String, n: Int = 0) = text\nText(\"Hello\", text = \"Again\") }" to
            listOf("text \"Hello\"", "text \"Again\""),
        "$TEXT\nfun demo() { fun Text(vararg text: String) = text\nText(\"debug\", \"more\") }" to emptyList(),
        "$TEXT\nfun demo() { fun Text(vararg text: String, n: Int) = text\nText(\"debug\", n = 2) }" to emptyList(),
    )

    @Test
    fun `a number literal is of the kind its parameter names, or the call is another's`() = assertEach(
        "$STROKE\nfun demo() { fun Stroke(width: Int) = width\nStroke(width = 2f) }" to listOf("raw 2f"),
        "$STROKE\nfun demo() { fun Stroke(width: Float) = width\nStroke(width = -2f) }" to emptyList(),
        "$STROKE\nfun demo() { fun Stroke(width: Float?) = width\nStroke(width = 2f) }" to emptyList(),
        "$STROKE\nfun demo() { fun Stroke(width: Double) = width\nStroke(width = 2f) }" to listOf("raw 2f"),
        "$STROKE\nfun demo() { fun Stroke(width: Float) = width\nStroke(width = 2) }" to listOf("raw 2"),
        "import androidx.compose.animation.core.tween\nfun demo() { fun tween(n: Long) = n\ntween(120)\ntween(120L) }" to emptyList(),
        "import androidx.compose.animation.core.tween\nfun demo() { fun tween(n: Double) = n\ntween(120) }" to listOf("raw 120"),
        "import androidx.compose.animation.core.tween\nfun demo() { fun tween(n: Int) = n\ntween(0x1F)\ntween(1_000) }" to emptyList(),
    )

    @Test
    fun `a call in a lambda can be a member of its receiver`() = assertEach(
        "$WRITER\nclass Panel { val Text = \"tag\"\n@Composable fun draw(writer: Writer) = with(writer) { Text(\"debug\") } }" to emptyList(),
        "$WRITER\nfun draw(writer: Writer) = with(writer) { Text(\"debug\") }" to emptyList(),
        "$WRITER\nfun Writer.draw() = Text(\"debug\")" to emptyList(),
        "$WRITER\nclass Loud : Writer() { fun draw() = Text(\"debug\") }" to emptyList(),
        // No receiver, or a member that does not take the call.
        "$WRITER\nfun draw() = Text(\"Hello\")" to listOf("text \"Hello\""),
        "$TEXT\nclass Writer { fun Text(n: Int) = n }\nfun draw(writer: Writer) = with(writer) { Text(\"Hello\") }" to listOf("text \"Hello\""),
        // A value stays what it was: a member of the name says nothing against it.
        "$REMEMBER\nclass Store { fun remember(block: () -> Dp) = block() }\nfun a(gap: Dp) = Box { Modifier.padding(remember { gap }) }" to emptyList(),
        "$REMEMBER\nclass Store { fun remember(block: () -> Dp) = block() }\nfun a() = Box { Modifier.padding(remember { brandGap() }) }" to
            listOf("token brandGap()"),
        "$CORNER\nclass Cut { fun RoundedCornerShape(n: Int) = n }\nval cut = 50\nfun a() = Box { Modifier.clip(RoundedCornerShape(cut)) }" to emptyList(),
        "class Unit4 { fun Dp(v: Float) = v }\nfun a() = Box { Modifier.padding(Dp(4f)) }" to emptyList(),
    )

    @Test
    fun `a scope function of the file's own keeps the receiver when its parameter has none`() = assertEach(
        "$SEMANTICS\nclass Panel { fun also(block: () -> Unit) = block()\nfun draw() = Modifier.semantics { also { paneTitle = \"Hello\" } } }" to
            listOf("text \"Hello\""),
        "$SEMANTICS\nclass Panel { fun also(block: Settings.() -> Unit) {}\nfun draw() = Modifier.semantics { also { paneTitle = \"Mine\" } } }" to
            emptyList(),
        "$SEMANTICS\nfun draw() { fun also(block: (() -> Unit)?) {}\nModifier.semantics { also({ paneTitle = \"Hello\" }) } }" to
            listOf("text \"Hello\""),
        "$SEMANTICS\nfun draw() { fun also(block: Slot) {}\nModifier.semantics { also { paneTitle = \"Mine\" } } }" to emptyList(),
        "$SEMANTICS\nclass Panel { fun draw(n: Item?) = Modifier.semantics { n?.also { paneTitle = \"Hello\" } } }" to listOf("text \"Hello\""),
    )

    @Test
    fun `an alias of the file is the class it names`() = assertEach(
        "typealias Stroke = androidx.compose.ui.graphics.drawscope.Stroke\nfun demo() = Stroke(width = 2f)" to listOf("raw 2f"),
        "import androidx.compose.ui.graphics.drawscope.Stroke as DrawStroke\ntypealias Line = DrawStroke\ntypealias Stroke = Line\nfun demo() = Stroke(width = 2f)" to
            listOf("raw 2f"),
        "typealias Color = androidx.compose.ui.graphics.Color\nfun demo() = Color.Red" to listOf("raw Color.Red"),
        "typealias Color = androidx.compose.ui.graphics.Color\nfun demo() = Color(0xFF112233)" to listOf("raw Color(0xFF112233)"),
        "typealias Modifier = androidx.compose.ui.Modifier\nfun demo() = Modifier.padding(brandGap())" to listOf("token brandGap()"),
        // An alias of another class, of the file or not, and one that names itself.
        "typealias Stroke = com.example.pdf.Stroke\nfun demo() = Stroke(width = 2f)" to emptyList(),
        "typealias Color = com.example.pdf.Color\nfun demo() { Color.Red\nColor(0xFF112233) }" to emptyList(),
        "typealias Modifier = com.example.pdf.Modifier\nfun demo() = Modifier.padding(brandGap())" to emptyList(),
        "class Line(val width: Float)\ntypealias Stroke = Line\nfun demo() = Stroke(width = 2f)" to emptyList(),
        "typealias Stroke = Line\ntypealias Line = Stroke\nfun demo() = Stroke(width = 2f)" to emptyList(),
    )

    @Test
    fun `a call on this is the class's own member, outside every lambda`() = assertEach(
        "$TWEEN\nclass Motion { fun tween(durationMillis: Int) = durationMillis\nfun demo() = this.tween(120) }" to emptyList(),
        "$TWEEN\nclass Motion { fun tween(durationMillis: Int) = durationMillis\nfun demo() = tween(120) }" to emptyList(),
        "$TWEEN\nclass Motion { fun tween(name: String) = name\nfun demo() = this.tween(120) }" to listOf("raw 120"),
        "$TWEEN\nclass Motion { fun tween(durationMillis: Int) = durationMillis }\nclass Other { fun demo() = this.tween(120) }" to listOf("raw 120"),
    )

    @Test
    fun `a wrapper of the file under Compose's name is judged by its parameters' names alone`() = assertEach(
        "$WRAPPER\n@Composable fun demo() = Text(\"Hello\")" to emptyList(),
        "$WRAPPER\n@Composable fun demo() = Text(title = \"Hello\")" to listOf("text \"Hello\""),
    )

    private companion object {
        const val WRAPPER = "import androidx.compose.material3.Text as M3Text\n@Composable fun Text(title: String) = M3Text(title)"
        const val TWEEN = "import androidx.compose.animation.core.tween"
        const val SEMANTICS = "import androidx.compose.ui.semantics.paneTitle\nimport androidx.compose.ui.semantics.semantics"
        const val REMEMBER = "import androidx.compose.runtime.remember"
        const val WRITER = "$TEXT\nopen class Writer { fun Text(text: String) = Unit }"
        const val CONFIGURED = "fun configuredGap(): Dp = Dp.Unspecified"
        const val GAP = "$CONFIGURED\nprivate val gap = configuredGap()"
        const val BASE = "$CONFIGURED\nopen class Base"
        const val STYLE = "$CONFIGURED\nopen class Style { val gap = configuredGap() }"
    }
}
