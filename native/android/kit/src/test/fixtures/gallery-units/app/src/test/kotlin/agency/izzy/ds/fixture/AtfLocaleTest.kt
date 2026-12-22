// test input: the JVM's default locale around a run of the Accessibility Test Framework.
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.runJvmAtf
import android.app.Activity
import android.content.Context
import android.os.Looper
import android.view.View
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "fr")
class AtfLocaleTest {
    /** Records the default locale the framework reads while it reads the view. */
    private class Seen(context: Context) : View(context) {
        val locales = mutableSetOf<Locale>()

        override fun onInitializeAccessibilityNodeInfo(info: android.view.accessibility.AccessibilityNodeInfo) {
            locales += Locale.getDefault()
            super.onInitializeAccessibilityNodeInfo(info)
        }
    }

    @Test
    fun theDefaultLocaleIsTheViewsDuringTheRunAndTheEarlierOneAfterIt() {
        val before = Locale.getDefault()
        try {
            val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
            val view = Seen(activity)
            activity.setContentView(view)
            shadowOf(Looper.getMainLooper()).idle()
            view.locales.clear()
            Locale.setDefault(Locale.JAPAN)
            assertTrue("the framework gave results", runJvmAtf(view).isNotEmpty())
            assertEquals(setOf("fr"), view.locales.map { it.language }.toSet())
            assertEquals(Locale.JAPAN, Locale.getDefault())
        } finally {
            Locale.setDefault(before)
        }
    }
}
