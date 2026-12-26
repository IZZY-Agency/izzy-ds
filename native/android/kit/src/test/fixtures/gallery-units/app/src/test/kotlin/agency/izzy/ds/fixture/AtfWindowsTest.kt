// test input: the accessibility run over a list of windows that lacks the preview's own.
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.runJvmAtfInWindows
import android.app.Activity
import android.os.Looper
import android.widget.Button
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class AtfWindowsTest {
    /** A list Roborazzi could not read is empty: the preview's window is still checked, and the run is not a completed one. */
    @Test
    fun aListWithoutThePreviewsOwnWindowGivesItsFindingsAndNoCompletedRun() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setContentView(Button(activity).apply { text = "a button" })
        shadowOf(Looper.getMainLooper()).idle()
        val root = activity.window.decorView
        val listed = runJvmAtfInWindows(root) { listOf(root) }
        assertTrue("the framework gave results", listed.results.isNotEmpty() && listed.checksRun > 0)
        assertTrue("a run over the listed window is a completed one", listed.completed)
        val unlisted = runJvmAtfInWindows(root) { emptyList() }
        assertEquals(listed.results, unlisted.results)
        assertEquals(false, unlisted.completed)
    }
}
