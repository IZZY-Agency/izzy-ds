package agency.izzy.ds.kit.repo

import agency.izzy.ds.kit.takesInputAt
import agency.izzy.ds.kit.touchableRegionOf
import android.graphics.Rect
import android.graphics.Region
import android.os.Build
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.InputDevice
import android.view.InputEvent
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager.LayoutParams
import android.view.inspector.WindowInspector
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.ComposeTimeoutException
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogWindowProvider
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * Which of Compose's windows take the input at a place from the screen under them, on a device: izzy-ds's kit leaves a text
 * under a window's paint or dim out only there. The kit's own rule ([takesInputAt], which its measurement on the JVM asks) is
 * asked here for real windows, and a real touch and a real key say whether the system does the same with them.
 */
class WindowTouchesTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()
    private var above by mutableStateOf<(@Composable () -> Unit)?>(null)
    private var window: View? = null // that of the content [above]
    private val focus = FocusRequester()
    private var middle = 0 to 0 // of the content [above], in the pixels of its window
    private var within = 0 // the touches that reached it
    private var touches = 0
    private var keys = 0

    /** Where the touch goes: into the middle of the window, or to a place of the screen it does not cover. */
    private enum class At { WITHIN, BESIDE }

    private class Case(val name: String, val at: At, val region: Boolean = false, val content: @Composable () -> Unit)

    /** What was seen: whether the kit says that the window takes the input, and whether the touch and the key reached the screen. */
    private data class Seen(val name: String, val takesInput: Boolean, val touch: Boolean, val key: Boolean)

    @Composable
    private fun Content(modifier: Modifier) {
        val view = LocalView.current
        SideEffect { window = view.rootView }
        Box(
            modifier.onGloballyPositioned { c -> middle = c.boundsInWindow().center.let { it.x.toInt() to it.y.toInt() } }
                .pointerInput(Unit) { awaitEachGesture { awaitFirstDown(); within++ } },
        )
    }

    @Composable
    private fun Small() = Content(Modifier.size(80.dp).background(Color.White))

    @Composable
    private fun Tint() = Content(Modifier.fillMaxSize().background(Color(0x1A3355FF)))

    @Composable
    private fun NotTouchModal(content: @Composable () -> Unit) = Dialog({}) {
        val window = (LocalView.current.parent as DialogWindowProvider).window
        SideEffect { window.addFlags(LayoutParams.FLAG_NOT_TOUCH_MODAL) }
        content()
    }

    @OptIn(ExperimentalMaterial3Api::class)
    private val cases = listOf(
        Case("Dialog", At.BESIDE) { Dialog({}) { Small() } },
        Case("ModalBottomSheet", At.WITHIN) { ModalBottomSheet({}, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) { Small(); Text("In the sheet") } },
        Case("Popup that takes the keys, as a menu", At.BESIDE) { Popup(properties = PopupProperties(focusable = true)) { Small() } },
        Case("Popup over the touch", At.WITHIN) { Popup { Tint() } },
        Case("Popup beside the touch", At.BESIDE) { Popup { Small() } },
        Case("Popup nobody can touch", At.WITHIN) { Popup(properties = PopupProperties(flags = LayoutParams.FLAG_NOT_TOUCHABLE or LayoutParams.FLAG_NOT_FOCUSABLE)) { Tint() } },
        Case("Dialog that is not touch modal, beside it", At.BESIDE) { NotTouchModal { Small() } },
        Case("Dialog that is not touch modal, in it", At.WITHIN) { NotTouchModal { Small() } },
        Case("Dialog whose touchable region is elsewhere", At.WITHIN, region = true) { Dialog({}) { Small() } },
    )

    private fun frameOf(view: View): Rect = IntArray(2).also(view::getLocationOnScreen).let { Rect(it[0], it[1], it[0] + view.width, it[1] + view.height) }

    private fun <T> onUi(what: () -> T): T = compose.runOnUiThread<T> { what() }

    private fun inject(event: InputEvent) =
        assertTrue("the system refused $event", InstrumentationRegistry.getInstrumentation().uiAutomation.injectInputEvent(event, true))

    private fun touch(x: Int, y: Int) {
        val start = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(start, SystemClock.uptimeMillis(), action, x.toFloat(), y.toFloat(), 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
            try {
                inject(event)
            } finally {
                event.recycle()
            }
        }
    }

    private fun press() {
        val start = SystemClock.uptimeMillis() // the system drops a key of long ago
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            inject(KeyEvent(start, SystemClock.uptimeMillis(), action, KeyEvent.KEYCODE_A, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD))
        }
    }

    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)).bufferedReader().use { it.readText() }

    /** The window of the whole device that has the focus, in the window manager's words. */
    private fun focused(): String = shell("dumpsys window displays").lineSequence().firstOrNull { "mCurrentFocus=" in it }?.substringAfter("mCurrentFocus=")?.trim() ?: "no window"

    /**
     * Waits until the screen has the focus. The system's error dialog of another app keeps it from every screen until someone
     * closes it: CI's emulator gets one when its launcher is sent a key before it has a window (issue #237). Such a dialog is
     * closed, which ends an app that does not respond; one about this app stays, and fails the test. The shell sends the
     * broadcast, which since Android 12 an app may not, but the shell holds the permission for it (packages/Shell of API 35).
     */
    private fun waitForTheScreensFocus(before: String) {
        val holder = focused()
        val other = Regex("Application (?:Not Responding|Error): ([\\w.:]+)").find(holder)?.groupValues?.get(1)
        if (other != null && !other.startsWith(compose.activity.packageName)) {
            println("izzy-ds focus: closing the system's dialog \"$holder\"")
            shell("am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS")
        }
        try {
            compose.waitUntil("the screen has the focus before $before", 10_000) { onUi { compose.activity.window.decorView.hasWindowFocus() } }
        } catch (e: ComposeTimeoutException) {
            throw AssertionError("the screen did not get the focus before $before; ${focused()} has it", e)
        }
    }

    /** Waits until the window of [case] is on the screen, stands still and has the focus it asks for, and gives its frame. */
    private fun settled(case: Case): Pair<View, Rect> {
        var last = Rect()
        compose.waitUntil(case.name + " is on the screen", 10_000) {
            onUi {
                val w = window ?: return@onUi false
                val frame = frameOf(w)
                val still = !frame.isEmpty && frame == last
                last = frame
                val takesKeys = ((w.layoutParams as LayoutParams).flags and LayoutParams.FLAG_NOT_FOCUSABLE) == 0
                val root = compose.activity.window.decorView
                still && w !== root && w.isAttachedToWindow && WindowInspector.getGlobalWindowViews().any { it === w } && (if (takesKeys) w else root).hasWindowFocus()
            }
        }
        return window!! to last
    }

    /** Touches [x], [y] until the touch [arrives]: the system gives its input a window, and what becomes of one, only some frames after the app has it. */
    private fun ready(case: Case, what: String, x: Int, y: Int, arrives: () -> Boolean) = compose.waitUntil("the window was not ready: ${case.name}, $what at $x, $y", 10_000) {
        touch(x, y)
        compose.waitForIdle()
        onUi(arrives)
    }

    /**
     * What the kit's own reader must say of a window that was given [region]. It reads a field of the platform's, which the
     * platform may refuse to an app on a device: then the kit takes the window for one that takes no touch.
     */
    private fun readable(view: View, region: Region): Region = try {
        view.rootSurfaceControl!!.javaClass.getDeclaredField("mTouchableRegion")
        region
    } catch (_: NoSuchFieldException) {
        Region()
    }

    @Test
    fun theInputReachesTheScreenWhereTheKitSaysIt() {
        compose.setContent {
            Box(Modifier.fillMaxSize().background(Color.White).clickable { touches++ }) {
                Box(Modifier.size(1.dp).focusRequester(focus).onKeyEvent { keys++; true }.focusable())
            }
            above?.let { key(it) { it() } }
        }
        compose.waitForIdle()
        val seen = cases.map { case ->
            onUi { window = null; above = null }
            waitForTheScreensFocus(case.name)
            onUi { focus.requestFocus(); above = case.content }
            compose.waitForIdle()
            val (view, frame) = settled(case)
            val region = if (case.region) Region(0, 0, 1, 1) else null
            // a window nobody can touch has nothing to wait for: the screen has the touches before it is there, and after
            if (onUi { (view.layoutParams as LayoutParams).flags and LayoutParams.FLAG_NOT_TOUCHABLE } == 0) {
                val (x, y) = onUi { frame.left + middle.first to frame.top + middle.second }
                val before = onUi { within }
                ready(case, "a touch of its content", x, y) { within > before }
            }
            if (region != null) {
                onUi { view.rootSurfaceControl!!.setTouchableRegion(region); view.requestLayout() }
                val before = onUi { touches }
                ready(case, "a touch outside its touchable region", frame.left + frame.width() / 4, frame.top + frame.height() / 4) { touches > before }
                val read = onUi { touchableRegionOf(view) }
                assertEquals("${case.name}: the region the kit reads", onUi { readable(view, region) }, read)
                println("izzy-ds region: the platform ${if (read!!.isEmpty) "refuses it" else "gives it"} on Android ${Build.VERSION.SDK_INT}")
            }
            val screen = onUi { frameOf(compose.activity.window.decorView) }
            val (x, y) = when (case.at) {
                At.WITHIN -> frame.centerX() to frame.centerY()
                // half way between the window and the side of the screen that is farther from it, and off the bars at the edges
                At.BESIDE -> screen.centerX() to if (frame.top - screen.top > screen.bottom - frame.bottom) (screen.top + frame.top) / 2 else (frame.bottom + screen.bottom) / 2
            }
            assertEquals("${case.name}: $x, $y and the window's $frame", case.at == At.WITHIN, frame.contains(x, y))
            assertTrue("${case.name}: $x, $y is on the screen $screen", screen.contains(x, y))
            touches = 0
            keys = 0
            press()
            touch(x, y)
            compose.waitForIdle()
            Seen(case.name, onUi { (view.layoutParams as LayoutParams).takesInputAt(x, y, frame, region) }, touches > 0, keys > 0)
        }
        assertEquals(
            listOf(
                Seen("Dialog", takesInput = true, touch = false, key = false),
                Seen("ModalBottomSheet", takesInput = true, touch = false, key = false),
                Seen("Popup that takes the keys, as a menu", takesInput = true, touch = false, key = false),
                Seen("Popup over the touch", takesInput = false, touch = false, key = true),
                Seen("Popup beside the touch", takesInput = false, touch = true, key = true),
                Seen("Popup nobody can touch", takesInput = false, touch = true, key = true),
                Seen("Dialog that is not touch modal, beside it", takesInput = false, touch = true, key = false),
                Seen("Dialog that is not touch modal, in it", takesInput = true, touch = false, key = false),
                Seen("Dialog whose touchable region is elsewhere", takesInput = false, touch = true, key = false),
            ),
            seen,
        )
    }
}
