package agency.izzy.ds.example

import agency.izzy.ds.example.ui.components.DsButton
import agency.izzy.ds.example.ui.components.DsCard
import agency.izzy.ds.example.ui.components.DsEmptyState
import agency.izzy.ds.example.ui.components.DsTextField
import agency.izzy.ds.example.ui.components.DsTopBar
import agency.izzy.ds.example.ui.services.serviceCatalog
import agency.izzy.ds.example.ui.theme.ExampleFonts
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsFocus
import agency.izzy.ds.tokens.DsMotion
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTheme
import android.widget.Magnifier
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.interaction.FocusInteraction
import androidx.compose.foundation.interaction.HoverInteraction
import androidx.compose.foundation.interaction.Interaction
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PixelMap
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.LayoutDirection
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performMouseInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flowOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/**
 * What the components draw in the states a person meets together (focused under a pointer, focused beside a selected
 * neighbour) and the gallery shows one at a time, read from the pixels: the spec's focus ring, `focus.ring.width` wide
 * and `focus.ring.offset` clear of the control on every side, and no look beyond the spec's.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w411dp-h891dp-420dpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ComponentLooksTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private var page = Color.Unspecified
    private var ring = Color.Unspecified

    private fun string(id: Int, vararg args: Any): String = compose.activity.getString(id, *args)
    private fun px(dp: Dp): Int = with(compose.density) { dp.roundToPx() }

    /** [content] on the page's colour, with room around it for the ring. */
    private fun show(content: @Composable () -> Unit) {
        compose.setContent {
            DsTheme(fonts = ExampleFonts) {
                page = DsColor.surfacePage
                ring = DsColor.focusRing
                Box(Modifier.testTag(SHOT).background(DsColor.surfacePage).padding(DsSpace.pageGutter)) { content() }
            }
        }
        compose.waitForIdle()
    }

    private fun shot(): PixelMap = compose.onNodeWithTag(SHOT).captureToImage().toPixelMap()

    /**
     * From the edge of [line] inwards: how many pixels the ring is wide (0 when what comes first is not the ring; its
     * edges lie between two pixels, so its middle tells), then how many of the page follow it.
     */
    private fun ringAndGap(line: List<Color>): Pair<Int, Int> {
        val inside = line.dropWhile { it near page }
        val first = inside.takeWhile { !(it near page) }
        if (first.isEmpty() || first.size > 2 * px(DsFocus.ringWidth) || !(first[first.size / 2] near ring)) return 0 to 0
        return first.size to inside.drop(first.size).takeWhile { it near page }.size
    }

    private fun assertRing(what: String, line: List<Color>) {
        val (width, gap) = ringAndGap(line)
        val (wantWidth, wantGap) = px(DsFocus.ringWidth) to px(DsFocus.ringOffset)
        assertTrue(
            "$what: the ring is $width px wide and $gap px clear, expected $wantWidth and $wantGap",
            abs(width - wantWidth) <= 1 && abs(gap - wantGap) <= 1,
        )
    }

    private fun PixelMap.row(y: Int) = (0 until width).map { this[it, y] }
    private fun PixelMap.column(x: Int) = (0 until height).map { this[x, it] }

    private fun assertRingOnEverySide(what: String, screen: PixelMap, box: Rect) {
        val row = screen.row(box.center.y.toInt())
        // beside the label, not through it
        val column = screen.column(box.left.toInt() + px(DsSpace.inlineXs))
        assertRing("$what, left", row)
        assertRing("$what, right", row.reversed())
        assertRing("$what, top", column)
        assertRing("$what, bottom", column.reversed())
    }

    private fun assertPrimaryRing(what: String, vararg state: Interaction) {
        show { DsButton(text = string(R.string.newsletter_subscribe), onClick = {}, interactionSource = Forced(*state)) }
        val button = compose.onNode(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
        assertRingOnEverySide(what, shot(), button.fetchSemanticsNode().boundsInRoot)
    }

    @Test
    fun theFocusedPrimaryHasTheRingAtOneDistanceOnEverySide() = assertPrimaryRing("focused", FocusInteraction.Focus())

    /** `Modifier.alpha` clips what it draws to the element's bounds, and the ring lies outside them. */
    @Test
    fun aPointerOnTheFocusedPrimaryDoesNotHideTheRing() =
        assertPrimaryRing("focused and hovered", FocusInteraction.Focus(), HoverInteraction.Enter())

    @Test
    fun theHoveredPrimaryHasNoShadow() {
        show { DsButton(text = string(R.string.newsletter_subscribe), onClick = {}, interactionSource = Forced(HoverInteraction.Enter())) }
        val screen = shot()
        val button = compose.onNode(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
        val column = screen.column(button.fetchSemanticsNode().boundsInRoot.left.toInt() + px(DsSpace.inlineXs))
        val fill = column[column.size / 2]
        val other = column.filterNot { it.exactly(page) || it.exactly(fill) }
        assertEquals("pixels that are neither the page nor the fill", emptyList<Color>(), other)
    }

    /**
     * On a narrow phone at the largest text a title's word can be wider than its line: then it is hyphenated between
     * syllables, not cut before its last letter ("Automatisatio / n"). A word that fits is never broken.
     */
    @Test
    @Config(qualifiers = "fr-w360dp-h6000dp-420dpi")
    fun aTitlesWordIsHyphenatedOnlyWhenItIsWiderThanItsLine() {
        var scale by mutableStateOf(1f)
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(scale)) {
                DsTheme(fonts = ExampleFonts) {
                    Column(Modifier.padding(DsSpace.pageGutter)) {
                        serviceCatalog.forEach { DsCard(string(it.num), string(it.title), string(it.subtitle), it.pageFr) }
                    }
                }
            }
        }
        compose.waitForIdle()
        assertEquals("at text 1x", emptyList<String>(), brokenTitles())
        scale = 2f
        compose.waitForIdle()
        assertEquals("at text 2x", listOf("Automatisa-tion"), brokenTitles())
    }

    /** The words of the titles that a line's end breaks, the break shown as a hyphen. */
    private fun brokenTitles(): List<String> = serviceCatalog.flatMap { service ->
        val text = string(service.title)
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode()
            .config[SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
        val lines = layouts.single()
        (0 until lines.lineCount - 1).map { lines.getLineEnd(it) }
            .filter { text[it - 1].isLetter() && text[it].isLetter() }
            .map { end ->
                val start = text.lastIndexOf(' ', end) + 1
                text.substring(start, end) + "-" + text.substring(end).substringBefore(' ')
            }
    }

    /** The site's `.btn-primary` moves to its 0.97 over `motion.duration.color` (Button.astro), so it is no jump. */
    @Test
    fun theKeyboardStopsAtTheCardsLinksAndNowhereElse() {
        lateinit var focus: FocusManager
        lateinit var input: InputModeManager
        val services = serviceCatalog.take(2)
        show {
            focus = LocalFocusManager.current
            input = LocalInputModeManager.current
            Column { services.forEach { DsCard(string(it.num), string(it.title), string(it.subtitle), it.pageEn) } }
        }
        compose.runOnIdle { assertTrue("the keyboard is in use", input.requestInputMode(InputMode.Keyboard) && input.inputMode == InputMode.Keyboard) }
        // round the two cards twice, wherever the keyboard started
        val stops = List(2 * services.size) {
            compose.runOnIdle { focus.moveFocus(FocusDirection.Next) }
            compose.waitForIdle()
            compose.onAllNodes(isFocused()).fetchSemanticsNodes().flatMap { node -> node.config.getOrElse(SemanticsProperties.ContentDescription) { listOf("no name") } }
        }
        val links = services.map { listOf(string(R.string.card_link_name, string(R.string.card_view_details), string(it.title))) }
        assertTrue("what has the focus after each Tab: $stops", stops.all { it in links } && stops.toSet() == links.toSet())
    }

    @Test
    @Config(shadows = [NoMagnifier::class])
    fun aLongPressSelectsAWordOfTheSubtitle() = assertSelects { performTouchInput { longClick(Offset(width / 10f, height / 4f)) } }

    @Test
    fun aMouseSelectsAWordOfTheSubtitle() = assertSelects { performMouseInput { doubleClick(Offset(width / 10f, height / 4f)) } }

    /** [gesture] on the card's subtitle leaves the selection's tint behind the pressed word. */
    private fun assertSelects(gesture: SemanticsNodeInteraction.() -> Unit) {
        val service = serviceCatalog.first()
        show { DsCard(string(service.num), string(service.title), string(service.subtitle), service.pageEn) }
        val subtitle = compose.onNodeWithText(string(service.subtitle))
        val before = subtitle.captureToImage().toPixelMap()
        subtitle.gesture()
        compose.waitForIdle()
        val after = subtitle.captureToImage().toPixelMap()
        val tinted = (0 until before.width).sumOf { x -> (0 until before.height).count { y -> before[x, y] != after[x, y] } }
        val word = px(DsSpace.stackXs) * px(DsSpace.stackXs) // far less than a word, far more than a caret
        assertTrue("the selection is drawn ($tinted pixels changed)", tinted > word)
    }

    @Test
    fun thePrimaryMovesToItsPressedSize() {
        val source = MutableInteractionSource()
        show { DsButton(text = string(R.string.newsletter_subscribe), onClick = {}, interactionSource = source) }
        fun width() = shot().let { s -> s.row(s.height / 2 - px(DsSpace.inlineSm)).count { !(it near page) } }
        val rest = width()
        compose.mainClock.autoAdvance = false
        compose.runOnIdle { source.tryEmit(PressInteraction.Press(Offset.Zero)) }
        val widths = List(DsMotion.durationColor / FRAME_MS + 3) {
            compose.mainClock.advanceTimeByFrame()
            width()
        }
        val pressed = widths.last()
        assertTrue("at rest $rest px, then frame by frame $widths", pressed < rest && widths.any { it in pressed + 1 until rest })
    }

    /** The spec's ring is the input's: the label above the box and the note below it stay outside. */
    @Test
    fun theFocusedFieldHasTheRingAroundItsBoxAlone() {
        val label = string(R.string.newsletter_email_label)
        val note = string(R.string.newsletter_note)
        show {
            DsTextField(
                state = rememberTextFieldState(),
                label = label,
                supportingText = note,
                interactionSource = Forced(FocusInteraction.Focus()),
            )
        }
        val screen = shot()
        val above = compose.onNodeWithText(label, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val below = compose.onNodeWithText(note, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val edge = px(DsSpace.pageGutter) - px(DsFocus.ringOffset) - px(DsFocus.ringWidth) / 2 - 1
        val rows = (0 until screen.height).filter { screen[edge, it] near ring }
        assertTrue("the ring has a left side", rows.isNotEmpty())
        assertTrue("the ring starts at ${rows.first()} px, under the label (${above.bottom} px)", rows.first() >= above.bottom - 1)
        assertTrue("the ring ends at ${rows.last()} px, above the note (${below.top} px)", rows.last() <= below.top + 1)
        assertRing("left", screen.row((rows.first() + rows.last()) / 2))
        assertRing("right", screen.row((rows.first() + rows.last()) / 2).reversed())
    }

    /** Right to left too: an address, typed or shown as the hint, starts on the left, as the web's `dir="ltr"` has it. */
    @Test
    fun theHintStartsWhereTheTypedAddressDoes() {
        val hint = string(R.string.newsletter_email_placeholder)
        val label = string(R.string.newsletter_email_label)
        show {
            DeviceConfigurationOverride(DeviceConfigurationOverride.LayoutDirection(LayoutDirection.Rtl)) {
                Column {
                    DsTextField(state = rememberTextFieldState(), label = label, placeholder = hint)
                    DsTextField(state = rememberTextFieldState(hint), label = label)
                }
            }
        }
        val screen = shot()
        // the first ink inside each box: past its border, on the rows its text takes
        val starts = compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().map { field ->
            val rows = (field.boundsInRoot.center.y.toInt()) until (field.boundsInRoot.bottom - px(DsSpace.inlineSm)).toInt()
            (px(DsSpace.pageGutter) + px(DsSpace.inlineXs) until screen.width).first { x -> rows.any { !(screen[x, it] near page) } }
        }
        assertTrue("the hint starts at ${starts[0]} px, the typed address at ${starts[1]} px", abs(starts[0] - starts[1]) <= 1)
    }

    /** The error stays in sight and in the field's `error`; its words are not a second stop for a screen reader. */
    @Test
    fun theErrorIsDrawnAndSaidOnce() {
        val error = string(R.string.newsletter_error)
        var red = Color.Unspecified
        show {
            red = DsColor.statusError
            DsTextField(state = rememberTextFieldState(), label = string(R.string.newsletter_email_label), error = error)
        }
        val field = compose.onNode(hasSetTextAction())
        field.assert(SemanticsMatcher.expectValue(SemanticsProperties.Error, error))
        compose.onAllNodesWithText(error, useUnmergedTree = true).assertCountEquals(0)
        val bounds = field.fetchSemanticsNode().boundsInRoot
        val screen = shot()
        val drawn = ((bounds.bottom - px(DsSpace.stackMd)).toInt() until bounds.bottom.toInt())
            .sumOf { y -> screen.row(y).count { it near red } }
        assertTrue("the error's words show under the box ($drawn px of its colour)", drawn > 100)
    }

    /** As on the web and iOS; Material sets the label 4 dp and the note 16 dp in. */
    @Test
    fun theFieldsLabelBoxAndNoteStartOnOneEdge() {
        val label = string(R.string.newsletter_email_label)
        val note = string(R.string.newsletter_note)
        show { DsTextField(state = rememberTextFieldState(), label = label, supportingText = note) }
        val box = compose.onNode(hasSetTextAction()).fetchSemanticsNode().boundsInRoot.left
        for (text in listOf(label, note)) {
            assertEquals(text, box, compose.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.left, 1f)
        }
    }

    /** Material stacks the selected segment above the others, and it covered the side of the ring they share. */
    @Test
    fun theSelectedLanguageDoesNotCoverTheRingOfTheFocusedOne() {
        show {
            DsTopBar(
                title = string(R.string.capabilities_section_label),
                language = "fr",
                onLanguageChange = {},
                focusedLanguage = Forced(FocusInteraction.Focus()),
            )
        }
        val screen = shot()
        val en = compose.onNodeWithText(string(R.string.lang_option_en)).fetchSemanticsNode().boundsInRoot
        val x = en.right.toInt() + px(DsFocus.ringOffset) + px(DsFocus.ringWidth) / 2
        val rows = en.top.toInt() until en.bottom.toInt()
        val shown = rows.count { screen[x, it] near ring }
        assertTrue("$shown of ${rows.count()} px of the ring's right side show", shown >= rows.count() * 0.95)
    }

    /** The ring is the focus look, as on [DsButton]: Material's tint would add a second one. */
    @Test
    fun theFocusedLanguageHasNoTint() {
        show {
            DsTopBar(
                title = string(R.string.capabilities_section_label),
                language = "en",
                onLanguageChange = {},
                focusedLanguage = Forced(FocusInteraction.Focus()),
            )
        }
        val en = compose.onNodeWithText(string(R.string.lang_option_en)).fetchSemanticsNode().boundsInRoot
        val inside = shot()[en.left.toInt() + px(DsSpace.inlineXs), en.center.y.toInt()]
        assertTrue("inside the focused segment: $inside, the page: $page", inside.exactly(page))
    }

    /** The bar spans the screen; its title starts where the content under it does. */
    /** The room between the bar's title and the language switch beside it in px, or null when the switch has a row of its own. */
    private fun roomBesideTheTitle(title: String): Float? {
        compose.waitForIdle()
        val text = compose.onNodeWithText(title).fetchSemanticsNode().boundsInRoot
        val switch = compose.onNodeWithText(string(R.string.lang_option_en)).fetchSemanticsNode().boundsInRoot
        return if (switch.top >= text.bottom) null else switch.left - text.right
    }

    @Test
    fun theLanguageSwitchStandsBesideTheTitleOnlyWithRoomBetweenThem() {
        val title = string(R.string.capabilities_section_label)
        var width by mutableStateOf(400.dp)
        compose.setContent {
            DsTheme(fonts = ExampleFonts) { Box(Modifier.width(width)) { DsTopBar(title, "en", onLanguageChange = {}) } }
        }
        val least = px(DsSpace.inlineMd)
        val spare = checkNotNull(roomBesideTheTitle(title)) { "one row at 400 dp" } - least
        val px = with(compose.density) { 1.toDp() }
        width -= px * spare.toInt()
        assertEquals("one row, with the least room", least.toFloat(), roomBesideTheTitle(title) ?: -1f, 1f)
        width -= px * 2
        assertEquals("a row of its own when that room is not there", null, roomBesideTheTitle(title))
    }

    @Test
    @Config(qualifiers = "fr-w392dp-h851dp-440dpi")
    fun theFrenchTitleAtTheLargestTextDoesNotTouchTheLanguageSwitch() {
        val title = string(R.string.capabilities_section_label)
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(2f)) {
                DsTheme(fonts = ExampleFonts) { DsTopBar(title, "fr", onLanguageChange = {}) }
            }
        }
        assertEquals("the switch has a row of its own", null, roomBesideTheTitle(title))
    }

    @Test
    fun theEmptyStatesTitleIsReadAsTheCatalogWritesItAndIsAHeading() {
        // the 404's own title is in capitals in the catalog; this one is not, so the two can be told apart
        val title = string(R.string.services_heading)
        show { DsEmptyState(title = title, message = string(R.string.not_found_message), action = null, onAction = {}) }
        compose.onNode(isHeading()).assert(SemanticsMatcher.expectValue(SemanticsProperties.Text, listOf(AnnotatedString(title))))
    }

    @Test
    fun theBarsTitleStartsOnThePageGutter() {
        val title = string(R.string.capabilities_section_label)
        compose.setContent { DsTheme(fonts = ExampleFonts) { DsTopBar(title = title, language = "en", onLanguageChange = {}) } }
        val left = compose.onNodeWithText(title).fetchSemanticsNode().boundsInRoot.left
        assertEquals("the title's left edge", px(DsSpace.pageGutter).toFloat(), left, 1f)
    }

    private companion object {
        const val SHOT = "shot"
        const val FRAME_MS = 16
    }
}

/** A source that is always in [state], as a pointer and a keyboard on one control put it. */
private class Forced(private vararg val state: Interaction) : MutableInteractionSource {
    override val interactions: Flow<Interaction> = flowOf(*state)
    override suspend fun emit(interaction: Interaction) = Unit
    override fun tryEmit(interaction: Interaction): Boolean = true
}

private infix fun Color.near(other: Color): Boolean = within(other, 0.06f)
private fun Color.exactly(other: Color): Boolean = within(other, 0.002f)
private fun Color.within(other: Color, limit: Float): Boolean =
    abs(red - other.red) < limit && abs(green - other.green) < limit && abs(blue - other.blue) < limit

/** The magnifier over a touch selection draws on a Surface of its own, which Robolectric lacks: without this, taking it away crashes. */
@Implements(Magnifier::class)
class NoMagnifier {
    @Implementation
    fun dismiss() = Unit
}
