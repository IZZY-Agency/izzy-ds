package agency.izzy.ds.example

import agency.izzy.ds.example.ui.services.ServicesScreen
import agency.izzy.ds.example.ui.services.serviceCatalog
import agency.izzy.ds.example.ui.theme.ExampleFonts
import agency.izzy.ds.tokens.DsTheme
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The services screen with IZZY's real services, in both languages (Plan 6 Task 25). A lazy list composes only what is
 * near the viewport, so each test scrolls to what it looks for.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ServicesScreenTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun string(id: Int): String = compose.activity.getString(id)

    /** The pages a test's taps opened, instead of a browser. */
    private val opened = mutableListOf<String>()

    private fun show(open: (String) -> Unit = { opened += it }) {
        val handler = object : UriHandler {
            override fun openUri(uri: String) = open(uri)
        }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides handler) { DsTheme(fonts = ExampleFonts) { ServicesScreen() } }
        }
        compose.waitForIdle()
    }

    private fun scrollTo(text: String) = compose.onNodeWithTag("services.list").performScrollToNode(hasText(text))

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
}
