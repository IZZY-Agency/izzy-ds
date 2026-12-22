package agency.izzy.ds.example

import agency.izzy.ds.example.gallery.ExampleGallery
import agency.izzy.ds.example.ui.components.DsButton
import agency.izzy.ds.example.ui.components.DsButtonVariant
import agency.izzy.ds.example.ui.components.DsCard
import agency.izzy.ds.example.ui.components.DsTextField
import agency.izzy.ds.example.ui.components.DsTopBar
import agency.izzy.ds.example.ui.services.page
import agency.izzy.ds.example.ui.services.serviceCatalog
import agency.izzy.ds.example.ui.theme.ExampleFonts
import agency.izzy.ds.kit.readMatrix
import agency.izzy.ds.kit.runJvmAtf
import agency.izzy.ds.kit.selectConfigs
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsSize
import agency.izzy.ds.tokens.DsTheme
import androidx.activity.ComponentActivity
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.LayoutDirection
import androidx.compose.ui.test.then
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.isHeading
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * The five components against their specs (examples/izzy/specs, Plan 6 Task 21): the gallery shows every spec state,
 * and each component exposes what its spec's accessibility asks for, in Android's terms.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ComponentContractTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun string(id: Int, vararg args: Any): String = compose.activity.getString(id, *args)

    /** The pages a test's taps opened, instead of a browser. */
    private val opened = mutableListOf<String>()
    private val uriHandler = object : UriHandler {
        override fun openUri(uri: String) {
            opened += uri
        }
    }

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides uriHandler) { DsTheme(fonts = ExampleFonts) { content() } }
        }
        compose.waitForIdle()
    }

    /**
     * The node's touch target, which is what Android and ATF judge: Material's controls keep their drawn size (a 40 dp
     * button) and reach 48 dp through `minimumInteractiveComponentSize`, which widens the touch bounds only.
     */
    private fun SemanticsNodeInteraction.assertTargetIsAtLeast(min: Dp): SemanticsNodeInteraction {
        val bounds = fetchSemanticsNode().touchBoundsInRoot
        with(compose.density) {
            val (w, h) = bounds.width.toDp() to bounds.height.toDp()
            assertTrue("touch target $w x $h, expected at least $min each way", w >= min - 0.5.dp && h >= min - 0.5.dp)
        }
        return this
    }

    @Test
    fun theGalleryShowsEveryStateOfEverySpecAndTheServicesScreen() {
        val fromSpecs = specStates()
        assertEquals(setOf("Button", "Card", "EmptyState", "Navigation", "TextField"), fromSpecs.map { it.first }.toSet())
        val fromGallery = ExampleGallery.entries.map { it.component to it.state }
        assertEquals("one gallery entry per (component, state)", fromGallery.toSet().size, fromGallery.size)
        // the services screen uses the top bar, the card and the button: rendered and audited as they are, with no spec of its own
        assertEquals(fromSpecs + ("ServicesList" to "default"), fromGallery.toSet())
    }

    /**
     * The example's render matrix, as `izzy-ds build` generates it from its tokens and a JVM run reads it: 14
     * configurations, 9 of them in a pull request's run, all rendered on the JVM (there are no emulator keys). A changed
     * matrix is a seen change.
     */
    @Test
    fun theMatrixHas14ConfigurationsNineForAPullRequestAllOnTheJvm() {
        val matrix = readMatrix(requireNotNull(System.getProperty("izzyds.matrix")) { "a JVM run passes izzyds.matrix" })
        assertEquals(EXPECTED_CONFIGS, matrix.configs.size)
        assertEquals(9, selectConfigs(matrix, "pr", emptyList()).size)
        assertEquals(14, selectConfigs(matrix, "nightly", emptyList()).size)
        assertEquals(setOf("jvm"), matrix.configs.map { it.screenshotEngine }.toSet())
    }

    @Test
    fun bothButtonVariantsAreButtonsAtLeastTheTargetSize() {
        val book = string(R.string.cta_book_scoping_call)
        val subscribe = string(R.string.newsletter_subscribe)
        show {
            androidx.compose.foundation.layout.Column {
                DsButton(text = subscribe, onClick = {})
                DsButton(text = book, onClick = {}, variant = DsButtonVariant.Secondary)
            }
        }
        for (label in listOf(subscribe, book)) {
            compose.onNodeWithText(label)
                .assert(SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Button))
                .assertTargetIsAtLeast(DsSize.targetAndroid)
        }
    }

    /**
     * The pressed look's 0.97 scale is drawn, not laid out: ATF judged the pressed gallery Button's touch target at 47 dp
     * when the scale was a graphicsLayer (Task 22's JVM run, all 14 configurations).
     */
    @Test
    fun thePressedButtonKeepsItsTouchTarget() {
        val pressed = ExampleGallery.entries.first { it.component == "Button" && it.state == "pressed" }
        compose.setContent { pressed.content() }
        compose.waitForIdle()
        val errors = runJvmAtf(compose.activity.window.decorView).filter { it.type == "ERROR" }
        assertEquals("ATF errors on the pressed Button", emptyList<Any>(), errors)
    }

    @Test
    fun aLoadingButtonIsDisabledAndReadsTheSitesSendingLabel() {
        val subscribe = string(R.string.newsletter_subscribe)
        show { DsButton(text = subscribe, onClick = {}, loading = true) }
        compose.onNodeWithText(string(R.string.button_sending)).assertIsNotEnabled()
        compose.onAllNodesWithText(subscribe).assertCountEquals(0)
    }

    @Test
    fun theTopBarsLanguagesAreNamedByTheirCodeAndDescribedByTheSitesText() {
        val chosen = mutableListOf<String>()
        show { DsTopBar(title = string(R.string.capabilities_section_label), language = "en", onLanguageChange = { chosen += it }) }
        compose.onNodeWithText(string(R.string.capabilities_section_label)).assert(isHeading())
        val segments = listOf(
            Triple(R.string.lang_option_en, R.string.nav_switch_to_english, "en"),
            Triple(R.string.lang_option_fr, R.string.nav_switch_to_french, "fr"),
        )
        for ((code, description, _) in segments) {
            val node = compose.onNodeWithText(string(code)).assertTargetIsAtLeast(DsSize.targetAndroid)
            val label = node.fetchSemanticsNode().config.getOrNull(SemanticsActions.OnClick)?.label
            assertEquals("${string(code)}'s click label", string(description), label)
        }
        compose.onNodeWithText(string(R.string.lang_option_en)).assertIsSelected()
        compose.onNodeWithText(string(R.string.lang_option_fr)).performClick()
        assertEquals(listOf("fr"), chosen)
    }

    /**
     * The gallery's screen title beside the language switch, on bars of 320 and 360 dp: the word is never broken over two
     * lines, and the switch stands beside the title where both fit on one line and on a row of its own below it where they
     * don't, with both targets whole and inside the bar.
     */
    @Test
    @Config(sdk = [35], qualifiers = "w411dp-h891dp")
    fun theTopBarNeverBreaksATitlesWordAndKeepsBothTargetsAtTheLargeTextSizes() {
        val titles = listOf(string(R.string.capabilities_section_label), "Expertises") // the label in English and in French
        var title by mutableStateOf(titles[0])
        var width by mutableStateOf(360.dp)
        var fontScale by mutableStateOf(1f)
        var direction by mutableStateOf(LayoutDirection.Ltr)
        show {
            DeviceConfigurationOverride(DeviceConfigurationOverride.FontScale(fontScale) then DeviceConfigurationOverride.LayoutDirection(direction)) {
                Box(Modifier.width(width).testTag("bar")) { DsTopBar(title = title, language = "en", onLanguageChange = {}) }
            }
        }
        for (w in listOf(360.dp, 320.dp)) for (d in LayoutDirection.entries) for (scale in listOf(1f, 1.3f, 1.5f, 2f)) for (t in titles) {
            width = w
            title = t
            fontScale = scale
            direction = d
            compose.waitForIdle()
            val at = "\"$t\" at $scale, $d, $w"
            val heading = compose.onNodeWithText(t)
            val lines = mutableListOf<TextLayoutResult>()
            heading.fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(lines)
            assertEquals("$at: lines of the one-word title", 1, lines.single().lineCount)

            val bar = compose.onNodeWithTag("bar").fetchSemanticsNode().boundsInRoot
            val titleBox = heading.fetchSemanticsNode().boundsInRoot
            val drawn = lines.single().getLineRight(0) - lines.single().getLineLeft(0)
            assertTrue("$at: the title, $drawn wide, is inside its box $titleBox", drawn <= titleBox.width + 1f)
            val boxes = listOf(R.string.lang_option_en, R.string.lang_option_fr).map { code ->
                compose.onNodeWithText(string(code)).assertTargetIsAtLeast(DsSize.targetAndroid).fetchSemanticsNode().boundsInRoot
            }
            for (box in boxes) {
                assertTrue("$at: a segment $box is inside the bar $bar, off its edges", box.left >= bar.left + 1f && box.right <= bar.right - 1f && box.bottom <= bar.bottom)
                assertFalse("$at: a segment $box is over the title $titleBox", box.overlaps(titleBox))
            }
            val below = boxes.all { it.top >= titleBox.bottom }
            if (scale == 1f && w == 360.dp) assertFalse("$at: the switch is beside the title", below)
            if (scale == 2f) assertTrue("$at: the switch is on its own row", below)
        }
    }

    @Test
    fun theTextFieldIsNamedByItsLabelAndShowsAnError() {
        val label = string(R.string.newsletter_email_label)
        val error = string(R.string.newsletter_error)
        show {
            DsTextField(
                state = rememberTextFieldState(),
                label = label,
                placeholder = string(R.string.newsletter_email_placeholder),
                supportingText = string(R.string.newsletter_note),
                error = error,
            )
        }
        val field = compose.onNode(hasSetTextAction())
        field.assert(SemanticsMatcher("named by its label") { node ->
            node.config.getOrNull(SemanticsProperties.Text).orEmpty().any { it.text == label } ||
                node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty().contains(label)
        })
        field.assert(SemanticsMatcher.expectValue(SemanticsProperties.Error, error))
        field.assertHeightIsAtLeast(DsSize.controlHeight)
    }

    @Test
    fun theCardIsATitleASelectableSubtitleAndOneLinkNamedByItsServiceThatOpensItsPage() {
        val service = serviceCatalog.first()
        val title = string(service.title)
        val subtitle = string(service.subtitle)
        val link = string(R.string.card_view_details)
        show { DsCard(num = string(service.num), title = title, subtitle = subtitle, page = service.pageEn) }

        compose.onNodeWithText(title).assert(isHeading())
        // the number is the site's catalog reference: shown, but not a TalkBack stop
        compose.onAllNodesWithText(string(service.num)).assertCountEquals(0)
        val linkNode = compose.onNodeWithContentDescription(string(R.string.card_link_name, link, title))
        linkNode.assertTargetIsAtLeast(DsSize.targetAndroid)
        assertTrue("the link has a click action", linkNode.fetchSemanticsNode().config.contains(SemanticsActions.OnClick))

        linkNode.performClick()
        assertEquals(listOf(service.pageEn), opened)
        compose.onNodeWithText(title).performTouchInput { click() }
        assertEquals("a tap on the title opens the page", listOf(service.pageEn, service.pageEn), opened)
        compose.onNodeWithText(subtitle).performTouchInput { click() }
        assertEquals("a tap on the subtitle opens nothing", 2, opened.size)

        val atf = runJvmAtf(compose.activity.window.decorView).filter { it.type == "ERROR" }
        assertEquals("ATF errors on the card", emptyList<Any>(), atf)
    }

    @Test
    fun aCardWhoseDeviceCannotOpenThePageDoesNotCrashOnATap() {
        val service = serviceCatalog.first()
        val title = string(service.title)
        val link = string(R.string.card_view_details)
        val tried = mutableListOf<String>()
        // What Compose UI 1.12.1's AndroidUriHandler does when no app opens the page: it wraps the
        // ActivityNotFoundException in an IllegalArgumentException("Can't open $uri.").
        val noBrowser = object : UriHandler {
            override fun openUri(uri: String) {
                tried += uri
                throw IllegalArgumentException("Can't open $uri.", android.content.ActivityNotFoundException())
            }
        }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides noBrowser) {
                DsTheme(fonts = ExampleFonts) {
                    DsCard(num = string(service.num), title = title, subtitle = string(service.subtitle), page = service.pageEn)
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithContentDescription(string(R.string.card_link_name, link, title)).performClick()
        compose.onNodeWithText(title).performTouchInput { click() }
        compose.waitForIdle()
        assertEquals("both taps tried to open the page", listOf(service.pageEn, service.pageEn), tried)
        compose.onNodeWithText(title).assert(isHeading())
    }

    @Test
    fun theCardLinkIsUnderlinedLikeTheSecondaryButton() {
        val service = serviceCatalog.first()
        val book = string(R.string.cta_book_scoping_call)
        val link = string(R.string.card_view_details)
        var muted = androidx.compose.ui.graphics.Color.Unspecified
        show {
            muted = DsColor.textMuted // both labels' colour at rest (the themed token is read in composition)
            androidx.compose.foundation.layout.Column {
                DsButton(text = book, onClick = {}, variant = DsButtonVariant.Secondary)
                DsCard(num = string(service.num), title = string(service.title), subtitle = string(service.subtitle), page = service.pageEn)
            }
        }
        // the site's `.btn-secondary` underline (components.css): `padding: 0 0 4px` and a 1 px line in the text's colour,
        // so the line lies 3 to 4 dp under the text's box; the font's own underline (TextDecoration) sits on the baseline
        val linkLayouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onNodeWithText(link, useUnmergedTree = true).fetchSemanticsNode()
            .config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(linkLayouts)
        val decoration = linkLayouts.single().layoutInput.style.textDecoration
        assertTrue("the card's link has no TextDecoration underline: $decoration", decoration == null || decoration == TextDecoration.None)
        val screen = compose.onRoot().captureToImage().toPixelMap()
        for (label in listOf(book, link)) {
            // the label's own box: the Text's semantics sit inside the underline's padding
            val box = compose.onNodeWithText(label, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
            val y = with(compose.density) { (box.bottom + 3.5.dp.toPx()).toInt() }
            val xs = box.left.toInt() until box.right.toInt()
            val inColour = xs.count { x ->
                val c = screen[x, y]
                abs(c.red - muted.red) < 0.06f && abs(c.green - muted.green) < 0.06f && abs(c.blue - muted.blue) < 0.06f
            }
            assertTrue("$label: the row 3.5 dp under its text is a line in its colour ($inColour of ${xs.count()} pixels)", inColour >= xs.count() * 0.9)
        }
    }

    @Test
    @Config(qualifiers = "fr")
    fun inFrenchTheGalleryCardOpensTheFrenchPage() {
        val card = ExampleGallery.entries.first { it.component == "Card" && it.state == "default" }
        compose.setContent { CompositionLocalProvider(LocalUriHandler provides uriHandler) { card.content() } }
        compose.waitForIdle()
        val service = serviceCatalog.first()
        compose.onNodeWithContentDescription(string(R.string.card_link_name, string(R.string.card_view_details), string(service.title)))
            .performClick()
        assertEquals(listOf(service.page("fr")), opened)
        assertEquals(service.pageFr, service.page("fr"))
    }

    @Test
    @Config(qualifiers = "+en-rXA")
    fun theCardLinkNamePatternKeepsBothPlaceholdersInThePseudoLocale() {
        val name = string(R.string.card_link_name, "LINK", "TITLE") // test input
        println("izzy-ds en-XA card_link_name: $name")
        assertTrue("en-XA keeps %1\$s before %2\$s: $name", name.indexOf("LINK") in 0 until name.indexOf("TITLE"))
    }

    @Test
    fun theThemeNeedsTheAppsFontsAndNeverFallsBackToASystemFont() {
        val e = assertThrows(IllegalStateException::class.java) {
            compose.setContent { DsTheme { Text("x") } } // test input
            compose.waitForIdle()
        }
        assertTrue("the message names DsFonts: ${e.message}", e.message.orEmpty().contains("DsFonts"))
    }

    private companion object {
        const val EXPECTED_CONFIGS = 14

        /** examples/izzy/specs, from the app module's folder (the unit tests' working directory). */
        val SPECS = File("../../specs")

        /** Every (name, state) the specs' front matter lists: a one-line `name:` and a one-line `states: [a, b]`. */
        fun specStates(): Set<Pair<String, String>> {
            val files = SPECS.walkTopDown().filter { it.isFile && it.extension == "md" }.toList()
            return files.flatMap { file ->
                val lines = file.readLines()
                if (lines.firstOrNull() != "---") return@flatMap emptyList()
                val front = lines.drop(1).takeWhile { it != "---" }
                val name = front.firstOrNull { it.startsWith("name: ") }?.removePrefix("name: ")?.trim()
                val states = front.firstOrNull { it.startsWith("states: ") }?.removePrefix("states: ")?.trim()
                if (name == null || states == null) return@flatMap emptyList()
                require(states.startsWith("[") && states.endsWith("]")) { "${file.path}: states is not a one-line list: $states" }
                states.removeSurrounding("[", "]").split(",").map { it.trim() }.filter { it.isNotEmpty() }.map { name to it }
            }.toSet()
        }
    }
}
