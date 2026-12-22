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

    /** A view the framework cannot read. */
    private class Unreadable(context: Context) : View(context) {
        override fun onInitializeAccessibilityNodeInfo(info: android.view.accessibility.AccessibilityNodeInfo): Unit =
            throw IllegalStateException("cannot be read")
    }

    /** The JVM has three default locales, and setting the general one sets the other two: each comes back as it was. */
    @Test
    fun theThreeDefaultLocalesComeBackAfterARunThatThrows() {
        val before = defaults()
        try {
            val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
            activity.setContentView(Unreadable(activity))
            shadowOf(Looper.getMainLooper()).idle()
            setDefaults(listOf(Locale.US, Locale.JAPAN, Locale.GERMANY))
            val thrown = runCatching { runJvmAtf(activity.window.decorView) }.exceptionOrNull()
            assertTrue("$thrown", generateSequence(thrown) { it.cause }.any { it.message == "cannot be read" })
            assertEquals(listOf(Locale.US, Locale.JAPAN, Locale.GERMANY), defaults())
        } finally {
            setDefaults(before)
        }
    }

    /** The general default, the display one and the format one. */
    private fun defaults(): List<Locale> =
        listOf(Locale.getDefault(), Locale.getDefault(Locale.Category.DISPLAY), Locale.getDefault(Locale.Category.FORMAT))

    private fun setDefaults(locales: List<Locale>) {
        Locale.setDefault(locales[0])
        Locale.setDefault(Locale.Category.DISPLAY, locales[1])
        Locale.setDefault(Locale.Category.FORMAT, locales[2])
    }
}
