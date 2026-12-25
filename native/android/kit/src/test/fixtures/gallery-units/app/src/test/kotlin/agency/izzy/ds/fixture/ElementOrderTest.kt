// test input: the order and the places of the elements of one screen on the JVM (element-order/ElementOrder.kt).
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.repo.ELEMENT_ORDER
import agency.izzy.ds.kit.repo.elementOrder
import agency.izzy.ds.kit.repo.showElementOrder
import agency.izzy.ds.kit.runJvmAtfInWindows
import android.os.Looper
import androidx.activity.ComponentActivity
import com.github.takahirom.roborazzi.InternalRoborazziApi
import com.github.takahirom.roborazzi.fetchRobolectricWindowRoots
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w400dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ElementOrderTest {
    @OptIn(InternalRoborazziApi::class)
    @Test
    fun theElementsAndTheirPlacesAreTheSameOnEveryEngineAndAtEveryRun() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.showElementOrder()
        shadowOf(Looper.getMainLooper()).idle()
        val windows = fetchRobolectricWindowRoots().map { it.decorView }
        repeat(3) {
            val atf = runJvmAtfInWindows(activity.window.decorView, windows)
            assertEquals(atf.results.filter { it.type == "NOT_RUN" && it.check == "WindowNotRead" }.toString(), true, atf.completed)
            assertEquals(ELEMENT_ORDER.joinToString("\n"), elementOrder(atf.results).joinToString("\n"))
        }
    }
}
