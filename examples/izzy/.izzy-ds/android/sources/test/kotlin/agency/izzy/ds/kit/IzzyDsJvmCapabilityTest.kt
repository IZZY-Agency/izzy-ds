package agency.izzy.ds.kit

import androidx.activity.ComponentActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * What the JVM renderer really does, kept as regression tests (Plan 6 Task 19): the pseudo-locales' strings resolve,
 * `ar-XB` lays Compose out right to left, and ATF sees Compose's nodes. Each test prints what it observed.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class IzzyDsJvmCapabilityTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private fun canary(): String {
        val activity = compose.activity
        val id = activity.resources.getIdentifier("izzy_ds_pseudo_canary", "string", activity.packageName)
        assertNotEquals("the kit's canary string is in the app's resources", 0, id)
        return activity.getString(id)
    }

    @Test
    @Config(qualifiers = "+en-rXA")
    fun enXa() {
        val seen = canary()
        println("izzy-ds capability enXa: canary=${escaped(seen)}")
        assertNotEquals(CANARY, seen)
        assertTrue("en-XA lengthens the canary, saw ${escaped(seen)}", seen.length > CANARY.length)
    }

    @Test
    @Config(qualifiers = "+ar-rXB")
    fun arXb() {
        val seen = canary()
        var direction: LayoutDirection? = null
        compose.setContent { direction = LocalLayoutDirection.current }
        compose.waitForIdle()
        println("izzy-ds capability arXb: canary=${escaped(seen)} layoutDirection=$direction")
        assertTrue("ar-XB adds a bidi control to the canary, saw ${escaped(seen)}", seen.any { it in BIDI_MARKS || it in BIDI_EMBEDDINGS })
        assertEquals(LayoutDirection.Rtl, direction)
    }

    @Test
    fun jvmAtf() {
        compose.setContent { Box(Modifier.size(30.dp).clickable {}) } // test input
        compose.waitForIdle()
        val results = runJvmAtf(compose.activity.window.decorView)
        results.forEach { println("izzy-ds capability jvmAtf: $it") }
        assertTrue(
            "a 30 dp clickable box gives a TouchTargetSizeCheck ERROR, saw $results",
            results.any { it.check == "TouchTargetSizeCheck" && it.type == "ERROR" },
        )
    }

    private companion object {
        const val CANARY = "izzy-ds canary"
        val BIDI_MARKS = '\u200E'..'\u200F'
        val BIDI_EMBEDDINGS = '\u202A'..'\u202E'

        /** The string with every character outside printable ASCII as `\uXXXX`, so the log shows the controls. */
        fun escaped(s: String): String = s.map { if (it.code in 0x20..0x7E) "$it" else "\\u%04X".format(it.code) }.joinToString("")
    }
}
