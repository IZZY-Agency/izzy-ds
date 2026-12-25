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

    private companion object {
        const val CONFIGURED = "fun configuredGap(): Dp = Dp.Unspecified"
        const val GAP = "$CONFIGURED\nprivate val gap = configuredGap()"
        const val BASE = "$CONFIGURED\nopen class Base"
        const val STYLE = "$CONFIGURED\nopen class Style { val gap = configuredGap() }"
    }
}
