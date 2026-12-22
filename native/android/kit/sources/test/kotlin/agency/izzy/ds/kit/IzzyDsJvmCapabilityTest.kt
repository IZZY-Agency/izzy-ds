package agency.izzy.ds.kit

import agency.izzy.ds.generated.IzzyDsThemeBridge
import android.content.ComponentName
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * What the JVM renderer really does, kept as regression tests (Plan 6 Task 19): the pseudo-locales' strings resolve,
 * `ar-XB` lays Compose out right to left, and ATF sees Compose's nodes. Each test prints what it observed. `bridge`
 * (Plan 6 Task 21) proves the theme bridge on the app's own gallery: the kit renders an app's content in a brand and an
 * appearance without ever calling the generated `DsTheme` itself.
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
        val supportsRtl = compose.activity.applicationInfo.flags and ApplicationInfo.FLAG_SUPPORTS_RTL != 0
        val why = if (supportsRtl) {
            "ar-XB laid Compose out ${direction}, not right to left"
        } else {
            "ar-XB laid Compose out left to right: the app's manifest does not declare right-to-left support; add " +
                "android:supportsRtl=\"true\" to the <application> element of src/main/AndroidManifest.xml (izzy-ds checks " +
                "every right-to-left configuration of the render matrix)"
        }
        assertEquals(why, LayoutDirection.Rtl, direction)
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

    /**
     * Compose puts "not enabled" on a control's node and leaves the text inside it enabled, so ATF's own rule for a view
     * that is not enabled (`TextContrastCheck` 13, contrast not judged) never fires on Compose. Each result says whether
     * its element, or an ancestor of it, is not enabled: true on the text of a disabled control, false on an enabled one's.
     */
    @Test
    fun jvmAtfInactive() = textResultsSay(enabled = false, expected = true)

    @Test
    fun jvmAtfActive() = textResultsSay(enabled = true, expected = false)

    private fun textResultsSay(enabled: Boolean, expected: Boolean) {
        compose.setContent { Box(Modifier.clickable(enabled = enabled) {}) { BasicText("Send") } } // test input
        compose.waitForIdle()
        val results = runJvmAtf(compose.activity.window.decorView)
        val onText = results.filter { it.element.startsWith("class:android.widget.TextView#") }
        onText.forEach { println("izzy-ds capability inactive(enabled=$enabled): $it") }
        assertTrue("ATF reports on the text node, saw $results", onText.isNotEmpty())
        assertTrue("every result on the text says elementOrAncestorNotEnabled=$expected, saw $onText", onText.all { it.elementOrAncestorNotEnabled == expected })
        assertTrue("no result on the window's root is inside a control, saw $results", results.filter { it.element.startsWith("class:com.android.internal.policy.DecorView") }.none { it.elementOrAncestorNotEnabled })
    }

    /**
     * The first entry of the gallery the `izzyds.gallery` meta-data names is the app's content, with the app's own
     * fonts; under the bridge it renders differently in `light` and `dark`. A gallery with no entry yet (a freshly
     * installed `AppGallery`) skips this test, so it never fails an app's build for lack of entries. Pixels that do not
     * differ are a generator bug (the generated theme ignores the bridge), never something to work around here.
     */
    @Test
    fun bridge() {
        val activity = compose.activity
        @Suppress("DEPRECATION") // the int-flags overload: Robolectric 4.17 lacks the ComponentInfoFlags one
        val info = activity.packageManager.getActivityInfo(ComponentName(activity, IzzyDsGalleryActivity::class.java), PackageManager.GET_META_DATA)
        val className = info.metaData?.getString("izzyds.gallery")
        assertTrue("the gallery activity has izzyds.gallery meta-data", className != null)
        val (gallery, error) = IzzyDsGalleryActivity.galleryFrom(className!!, activity.classLoader)
        assertTrue("izzyds.gallery loads: $error", gallery != null)
        assumeTrue("the gallery $className has no entry yet", gallery!!.entries.isNotEmpty())
        val entry = gallery.entries.first()
        val matrix = File(requireNotNull(System.getProperty("izzyds.matrix")) { "a JVM run passes izzyds.matrix" })
        val brand = JSONObject(matrix.readText()).getString("defaultBrand")

        var appearance by mutableStateOf("light")
        compose.setContent { IzzyDsThemeBridge.Provide(brand, appearance) { entry.content() } }
        compose.waitForIdle()
        val light = compose.onRoot().captureToImage()
        appearance = "dark"
        compose.waitForIdle()
        val dark = compose.onRoot().captureToImage()
        val differing = differingPixels(light, dark)
        println("izzy-ds capability bridge: ${entry.component}/${entry.state} brand=$brand ${light.width}x${light.height}, $differing pixels differ")
        assertEquals("both captures have the same size", light.width to light.height, dark.width to dark.height)
        assertTrue("${entry.component}/${entry.state} renders differently in light and dark under the bridge", differing > 0)
    }

    private companion object {
        const val CANARY = "izzy-ds canary"
        val BIDI_MARKS = '\u200E'..'\u200F'
        val BIDI_EMBEDDINGS = '\u202A'..'\u202E'

        /** The string with every character outside printable ASCII as `\uXXXX`, so the log shows the controls. */
        fun escaped(s: String): String = s.map { if (it.code in 0x20..0x7E) "$it" else "\\u%04X".format(it.code) }.joinToString("")

        fun differingPixels(a: ImageBitmap, b: ImageBitmap): Int {
            if (a.width != b.width || a.height != b.height) return a.width * a.height
            val (pa, pb) = a.toPixelMap() to b.toPixelMap()
            var n = 0
            for (x in 0 until a.width) for (y in 0 until a.height) if (pa[x, y] != pb[x, y]) n++
            return n
        }
    }
}
