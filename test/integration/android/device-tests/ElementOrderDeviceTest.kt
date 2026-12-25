package agency.izzy.ds.kit.repo

import agency.izzy.ds.kit.ElementNames
import agency.izzy.ds.kit.runAtfInWindows
import agency.izzy.ds.kit.runEmulatorAtf
import android.view.inspector.WindowInspector
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * Which live node each element of the framework's is, on a device (issue #214): the kit tells by the identity of its
 * accessibility node, which no emulator had shown. The screen and what must come of it are those of the kit's JVM test
 * (native/android/kit/src/test/fixtures/element-order), so both engines give the elements in one order, with the same places,
 * run after run. An element that matched no live node, or a node two elements, would have another count or place.
 */
class ElementOrderDeviceTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun theElementsAndTheirPlacesAreTheSameOnEveryEngineAndAtEveryRun() {
        compose.runOnUiThread { compose.activity.showElementOrder() }
        compose.waitForIdle()
        repeat(3) {
            val atf = compose.runOnUiThread {
                val root = compose.activity.window.decorView
                val windows = WindowInspector.getGlobalWindowViews()
                val names = ElementNames(listOf(root) + windows)
                runAtfInWindows(root, windows, names) { view -> runEmulatorAtf(view, Locale.ENGLISH, names) }
            }
            assertTrue("every window was read: ${atf.results.filter { it.check == "WindowNotRead" }}", atf.completed)
            assertEquals(ELEMENT_ORDER.joinToString("\n"), elementOrder(atf.results).joinToString("\n"))
        }
    }
}
