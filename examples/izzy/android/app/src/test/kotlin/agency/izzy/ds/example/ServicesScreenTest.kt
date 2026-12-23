package agency.izzy.ds.example

import agency.izzy.ds.example.ui.services.ServicesScreen
import agency.izzy.ds.example.ui.services.serviceCatalog
import agency.izzy.ds.example.ui.theme.ExampleFonts
import agency.izzy.ds.tokens.DsFocus
import agency.izzy.ds.tokens.DsTheme
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusManager
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.InputModeManager
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.WindowInsets
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isFocused
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.core.graphics.Insets
import androidx.core.view.WindowInsetsCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The services screen with IZZY's real services, in both languages (Plan 6 Task 25). Each test scrolls to what it
 * looks for.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ServicesScreenTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun string(id: Int, vararg values: Any): String = compose.activity.getString(id, *values)

    /** The pages a test's taps opened, instead of a browser. */
    private val opened = mutableListOf<String>()

    private lateinit var focus: FocusManager
    private lateinit var input: InputModeManager

    private fun show(bottomBar: Int = 0, open: (String) -> Unit = { opened += it }) {
        val insets = WindowInsetsCompat.Builder().setInsets(WindowInsetsCompat.Type.systemBars(), Insets.of(0, 0, 0, bottomBar)).build()
        val handler = object : UriHandler {
            override fun openUri(uri: String) = open(uri)
        }
        compose.setContent {
            DeviceConfigurationOverride(DeviceConfigurationOverride.WindowInsets(insets)) {
                focus = LocalFocusManager.current
                input = LocalInputModeManager.current
                CompositionLocalProvider(LocalUriHandler provides handler) { DsTheme(fonts = ExampleFonts) { ServicesScreen() } }
            }
        }
        compose.waitForIdle()
    }

    private fun scrollTo(text: String) = compose.onNodeWithText(text).performScrollTo()

    @Test
    @Config(qualifiers = "+fr")
    fun theFrenchScreenHasTheSitesTitleHeadingAndIntro() {
        show()
        compose.onNodeWithText("Expertises").assertIsDisplayed()
        compose.onNodeWithText("FR").assertIsSelected()
        compose.onNodeWithText(string(R.string.services_heading)).assertIsDisplayed()
        compose.onNodeWithText(string(R.string.services_intro)).assertExists()
    }

    @Test
    @Config(qualifiers = "+fr")
    fun everyServiceOfTheCatalogHasItsCardInFrench() {
        show()
        assertEquals(12, serviceCatalog.size)
        val titles = serviceCatalog.map { string(it.title) }
        assertTrue("$titles", titles.containsAll(listOf("Formation IA en entreprise", "Automatisation IA n8n")))
        for (title in titles) {
            scrollTo(title)
            compose.onNode(hasTestTag("services.card") and hasAnyDescendant(hasText(title))).assertIsDisplayed()
            compose.onAllNodes(hasText(title)).assertCountEquals(1)
        }
    }

    @Test
    @Config(qualifiers = "+fr")
    fun theFrenchCallToActionOpensTheFrenchContactPage() {
        show()
        scrollTo("Réserver un appel de cadrage")
        compose.onNodeWithText("Réserver un appel de cadrage").performClick()
        assertEquals(listOf("https://izzy.agency/fr/contactez-nous/"), opened)
    }

    @Test
    @Config(qualifiers = "+en")
    fun theEnglishCallToActionOpensTheEnglishContactPage() {
        show()
        compose.onNodeWithText("EN").assertIsSelected()
        scrollTo("Book a Scoping Call")
        compose.onNodeWithText("Book a Scoping Call").performClick()
        assertEquals(listOf("https://izzy.agency/en/contact/"), opened)
    }

    @Test
    @Config(qualifiers = "+en")
    fun aDeviceThatCannotOpenTheContactPageDoesNotCrashOnATap() {
        // as Compose's AndroidUriHandler fails when no app opens the page
        show { throw IllegalArgumentException("Can't open $it.", android.content.ActivityNotFoundException()) }
        scrollTo("Book a Scoping Call")
        compose.onNodeWithText("Book a Scoping Call").performClick()
        compose.onNodeWithText("Book a Scoping Call").assertIsDisplayed()
    }

    /** The introduction alone fills this screen: a list that composes only what is in view has no link for the Tab to go to. */
    @Test
    @Config(qualifiers = "+fr-w360dp-h640dp", fontScale = 2f)
    fun theKeyboardReachesEveryLinkOnASmallPhoneAtTheLargestText() = assertTheKeyboardWalksTheLinks()

    /** Compose scrolls to what has the focus only until it touches the scroller's edge, where the ring round it is cut and a bar lies over it. */
    @Test
    @Config(qualifiers = "+en-w411dp-h891dp")
    fun aLinkReachedByTheKeyboardShowsItsWholeRingClearOfTheBars() = assertTheKeyboardWalksTheLinks()

    private fun assertTheKeyboardWalksTheLinks() {
        val density = compose.activity.resources.displayMetrics.density
        val bar = (48 * density).toInt() // test input: the height of Android's bar with three buttons
        show(bottomBar = bar)
        compose.runOnIdle { assertTrue("the keyboard is in use", input.requestInputMode(InputMode.Keyboard)) }
        val screen = compose.onNodeWithTag("services.list").fetchSemanticsNode().boundsInRoot
        val top = compose.onNodeWithText("EN").fetchSemanticsNode().boundsInRoot.bottom
        val bottom = screen.bottom - bar
        val ring = (DsFocus.ringWidth + DsFocus.ringOffset).value * density
        val links = serviceCatalog.map { string(R.string.card_link_name, string(R.string.card_view_details), string(it.title)) }
        val cut = mutableListOf<String>()
        fun walk(way: FocusDirection): List<String> = List(links.size + 3) {
            compose.runOnIdle { focus.moveFocus(way) }
            compose.waitForIdle()
            val node = compose.onAllNodes(isFocused()).fetchSemanticsNodes().single()
            val name = node.config.getOrNull(SemanticsProperties.ContentDescription)?.single()
            // where it lies, not what of it the list still shows
            val above = node.positionInRoot.y - ring
            val below = node.positionInRoot.y + node.size.height + ring
            if (name in links && (above < top || below > bottom)) cut += "$way $name: $above to $below, of $top to $bottom"
            name
        }.filterNotNull().filter { it in links }
        assertEquals("Tab", links, walk(FocusDirection.Next).distinct())
        assertEquals("Shift+Tab", links.reversed(), walk(FocusDirection.Previous).distinct())
        assertEquals("rings that are cut or lie under a bar", emptyList<String>(), cut)
    }

    @Test
    fun theCardsAreAListOfTwelveForTalkBack() {
        show()
        val cards = compose.onNodeWithText(string(serviceCatalog.first().title)).fetchSemanticsNode()
        val lists = generateSequence(cards.parent) { it.parent }.mapNotNull { it.config.getOrNull(SemanticsProperties.CollectionInfo) }.toList()
        assertEquals(listOf(12 to 1), lists.map { it.rowCount to it.columnCount })
    }

    @Test
    fun theScreenComesBackWhereItWasScrolled() {
        val restoration = StateRestorationTester(compose)
        restoration.setContent { DsTheme(fonts = ExampleFonts) { ServicesScreen() } }
        val title = serviceCatalog[6].title
        val card = { compose.onNode(hasTestTag("services.card") and hasAnyDescendant(hasText(string(title)))) }
        scrollTo(string(title))
        val before = card().fetchSemanticsNode().positionInRoot
        restoration.emulateSavedInstanceStateRestore()
        compose.waitForIdle()
        assertEquals(before, card().fetchSemanticsNode().positionInRoot)
    }
}
