package agency.izzy.ds.example

import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.core.os.LocaleListCompat
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The app as it starts: the services screen, whose language switch sets the app's own locale. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "+en")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MainActivityTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @After
    fun theDevicesLanguageAgain() = AppCompatDelegate.setApplicationLocales(LocaleListCompat.getEmptyLocaleList())

    @Test
    fun theAppShowsTheServicesAndTheSwitchSetsTheAppsLanguage() {
        compose.onNodeWithTag("services.list").assertIsDisplayed()
        compose.onNodeWithText("FR").performClick()
        compose.waitForIdle()
        assertEquals("fr", AppCompatDelegate.getApplicationLocales().toLanguageTags())
    }
}
