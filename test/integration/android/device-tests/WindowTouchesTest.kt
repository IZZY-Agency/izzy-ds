package agency.izzy.ds.kit.repo

import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager.LayoutParams
import android.view.inspector.WindowInspector
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

/**
 * Which of Compose's windows leave nothing to use under them, on a device: izzy-ds's kit takes a window's tint or dim for a
 * modal one's scrim, and so does not judge the text under it, only where the window takes the touches of the screen
 * (TextContrastMeasure.kt, `takesTheTouchesOf`). It reads that from the window's flags and its frame, on the JVM. Here a real
 * touch says whether the system does the same with them.
 */
class WindowTouchesTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()
    private var case by mutableIntStateOf(0)
    private var reached = 0

    @Composable
    private fun Flags(on: Int, off: Int = 0) {
        val window = (LocalView.current.parent as DialogWindowProvider).window
        SideEffect { window.setFlags(on, on or off) }
    }

    @Composable
    private fun Small() = Box(Modifier.size(80.dp).background(Color.White))

    @Composable
    private fun Tint() = Box(Modifier.fillMaxSize().background(Color(0x1A3355FF)))

    @OptIn(ExperimentalMaterial3Api::class)
    private val above: List<Pair<String, @Composable () -> Unit>> = listOf(
        "Dialog" to { Dialog({}) { Small() } },
        "ModalBottomSheet" to { ModalBottomSheet({}, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) { Text("In the sheet") } },
        "Popup over the screen" to { Popup { Tint() } },
        "Popup beside the touch" to { Popup { Small() } },
        "Popup nobody can touch" to { Popup(properties = PopupProperties(flags = LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE)) { Tint() } },
        "Dialog that is not touch modal" to { Dialog({}) { Flags(LayoutParams.FLAG_NOT_TOUCH_MODAL); Small() } },
    )

    /** What the kit concludes from the window: the same rule as its own. */
    private fun takesTheTouches(window: View, screen: Rect): Boolean {
        val flags = (window.layoutParams as LayoutParams).flags
        val at = IntArray(2).also(window::getLocationOnScreen)
        val whole = Rect(at[0], at[1], at[0] + window.width, at[1] + window.height).contains(screen)
        return flags and LayoutParams.FLAG_NOT_TOUCHABLE == 0 && (flags and (LayoutParams.FLAG_NOT_TOUCH_MODAL or LayoutParams.FLAG_NOT_FOCUSABLE) == 0 || whole)
    }

    private fun touch(x: Float, y: Float) {
        val start = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
            InstrumentationRegistry.getInstrumentation().uiAutomation.injectInputEvent(event, true)
            event.recycle()
        }
    }

    @Test
    fun aTouchReachesTheScreenWhereTheWindowsFlagsSayIt() {
        compose.setContent {
            Box(Modifier.fillMaxSize().background(Color.White).clickable { reached++ })
            key(case) { above[case].second() }
        }
        val said = mutableListOf<Triple<String, Boolean, Boolean>>()
        for (i in above.indices) {
            compose.runOnUiThread { case = i; reached = 0 }
            compose.waitForIdle()
            val screen = Rect()
            val takes = compose.runOnUiThread<Boolean> {
                val root = compose.activity.window.decorView
                val at = IntArray(2).also(root::getLocationOnScreen)
                screen.set(at[0], at[1], at[0] + root.width, at[1] + root.height)
                takesTheTouches(WindowInspector.getGlobalWindowViews().last { it !== root }, screen)
            }
            // a third of the way down on the right: beside a small window in the middle or at the top left
            touch(screen.left + screen.width() * 0.8f, screen.top + screen.height() * 0.3f)
            compose.waitForIdle()
            said += Triple(above[i].first, takes, reached > 0)
        }
        assertEquals(
            listOf(
                Triple("Dialog", true, false), Triple("ModalBottomSheet", true, false), Triple("Popup over the screen", true, false),
                Triple("Popup beside the touch", false, true), Triple("Popup nobody can touch", false, true), Triple("Dialog that is not touch modal", false, true),
            ),
            said,
        )
    }
}
