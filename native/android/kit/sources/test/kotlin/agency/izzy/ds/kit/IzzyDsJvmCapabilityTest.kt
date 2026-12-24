package agency.izzy.ds.kit

import agency.izzy.ds.generated.IzzyDsThemeBridge
import android.content.ComponentName
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Dp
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

    /** izzy-ds says of each check whether a spec's exception may cover it, by this list (test/adapters/android/exception-rules.test.ts). */
    @Test
    fun jvmAtfHasTheChecksIzzyDsKnows() = assertEquals(
        listOf(
            "ClassNameCheck", "ClickableSpanCheck", "DuplicateClickableBoundsCheck", "DuplicateSpeakableTextCheck", "EditableContentDescCheck",
            "ImageContrastCheck", "LinkPurposeUnclearCheck", "RedundantDescriptionCheck", "SpeakableTextPresentCheck", "TextContrastCheck",
            "TextSizeCheck", "TouchTargetSizeCheck", "TraversalOrderCheck",
        ),
        atfChecks(),
    )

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
     * ATF cannot know the full size of an element a scrollable edge cuts, and gives a target there as `NOT_RUN`. The kit
     * records ATF's `isAgainstScrollableEdge` and Compose's own full size beside it: a 40 dp target of which 20 dp are on
     * the screen has a 48 dp touch area whole. ATF's fact alone does not say cut: a full-width text of the same list,
     * wholly on the screen, has it too.
     */
    @Test
    fun jvmAtfAtAScrollableEdge() {
        compose.setContent {
            BoxWithConstraints {
                val top = maxHeight - 20.dp
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    Box(Modifier.height(top)) { BasicText("Whole", Modifier.fillMaxWidth()) } // test input
                    Box(Modifier.size(60.dp, 40.dp).clickable {})
                    Spacer(Modifier.height(200.dp))
                }
            }
        }
        compose.waitForIdle()
        val results = runJvmAtf(compose.activity.window.decorView)
        val target = results.filter { it.check == "TouchTargetSizeCheck" && it.id in 3..5 }
        target.forEach { println("izzy-ds capability edge: $it") }
        assertEquals(
            "the cut target is a NOT_RUN at the edge with its full size, saw $results",
            listOf(Triple("NOT_RUN", true, FullSize(60, 48, cut = true))),
            target.map { Triple(it.type, it.elementAgainstScrollableEdge, it.elementFullSize) },
        )
        val text = results.filter { it.element.startsWith("class:android.widget.TextView#") }
        assertTrue("ATF reports on the text, saw $results", text.isNotEmpty())
        assertTrue("the whole full-width text is at the edge and not cut, saw $text", text.all { it.elementAgainstScrollableEdge && it.elementFullSize?.cut == false })
        assertTrue("a result with no element has neither, saw $results", results.filter { it.element == "none" }.none { it.elementAgainstScrollableEdge || it.elementFullSize != null })
    }

    /** ATF's results for one [row] of a list that can still scroll, whose top is [visible] above the screen's lower edge. */
    private fun resultsOfARow(visible: Dp, row: @Composable () -> Unit): List<AtfResult> {
        compose.setContent {
            BoxWithConstraints {
                val top = maxHeight - visible
                Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                    Spacer(Modifier.height(top))
                    row()
                    Spacer(Modifier.height(400.dp)) // test input
                }
            }
        }
        compose.waitForIdle()
        return runJvmAtf(compose.activity.window.decorView).also { r -> r.filter { it.elementFullSize != null }.forEach { println("izzy-ds capability transform: $it") } }
    }

    /** A row drawn at half its height is not cut: what is on the screen is held against its size there, not its layout's. */
    @Test
    fun jvmAtfOfAWholeRowDrawnSmaller() {
        val text = resultsOfARow(300.dp) { BasicText("Whole", Modifier.fillMaxWidth().graphicsLayer(scaleY = 0.5f).height(80.dp)) }
            .filter { it.element.startsWith("class:android.widget.TextView#") }
        assertTrue("ATF reports on the text, saw $text", text.isNotEmpty())
        assertTrue("it is at the edge, 40 dp high there and not cut, saw $text", text.all { it.elementAgainstScrollableEdge && it.elementFullSize?.height == 40 && !it.elementFullSize.cut })
    }

    /** 120 dp drawn at half height are 60 dp in the middle of the layout; 50 dp of layout above the edge show 20 of them. */
    @Test
    fun jvmAtfOfACutRowDrawnSmaller() {
        val target = resultsOfARow(50.dp) { Box(Modifier.graphicsLayer(scaleY = 0.5f).size(60.dp, 120.dp).clickable {}) }
            .filter { it.check == "TouchTargetSizeCheck" && it.id in 3..5 }
        assertEquals("the cut target has its size on the screen", listOf(FullSize(60, 60, cut = true)), target.map { it.elementFullSize })
    }

    /** The bounds of a turned or a mirrored element don't tell its size: it has none. */
    @Test
    fun jvmAtfOfATurnedRow() = noSizeFor { BasicText("Turned", Modifier.fillMaxWidth().graphicsLayer(rotationZ = 2f).height(80.dp)) }

    @Test
    fun jvmAtfOfAMirroredRow() = noSizeFor { BasicText("Mirrored", Modifier.fillMaxWidth().graphicsLayer(scaleX = -1f).height(80.dp)) }

    private fun noSizeFor(row: @Composable () -> Unit) {
        val text = resultsOfARow(300.dp, row).filter { it.element.startsWith("class:android.widget.TextView#") }
        assertTrue("ATF reports on the text, saw $text", text.isNotEmpty())
        assertTrue("no size is recorded for it, saw $text", text.all { it.elementFullSize == null })
    }

    /**
     * The sizes recorded for a cut 120 dp target three layouts below an [ancestor] of its size, whose layout is [visible]
     * on the screen. A turn of 60 degrees halves a side, so each edge is on a whole pixel, where ATF's bounds match the node's.
     * Less than the 32 dp ATF asks at the screen's edge has to be there, or it passes the target.
     */
    private fun sizesOfACutTargetUnder(ancestor: Modifier, between: Modifier = Modifier, visible: Dp = 30.dp): List<FullSize?> =
        resultsOfARow(visible) { Box(ancestor) { Box(between) { Box { Box(Modifier.size(120.dp).clickable {}) } } } }
            .filter { it.check == "TouchTargetSizeCheck" && it.id in 3..5 && it.elementAgainstScrollableEdge }.map { it.elementFullSize }

    /** A rotation out of the screen's plane leaves the target upright and looks like a smaller scale: its size is not known. */
    @Test
    fun jvmAtfUnderAnAncestorRotatedAboutX() =
        assertEquals(listOf(null), sizesOfACutTargetUnder(Modifier.graphicsLayer(rotationX = 60f), visible = 40.dp))

    @Test
    fun jvmAtfUnderAnAncestorRotatedAboutY() =
        assertEquals(listOf(null), sizesOfACutTargetUnder(Modifier.graphicsLayer(rotationY = 60f)))

    @Test
    fun jvmAtfUnderAnAncestorRotatedNearTheCamera() =
        assertEquals(listOf(null), sizesOfACutTargetUnder(Modifier.graphicsLayer(rotationX = 60f, cameraDistance = 2f), visible = 40.dp))

    @Test
    fun jvmAtfUnderATurnedAncestor() =
        assertEquals(listOf(null), sizesOfACutTargetUnder(Modifier.graphicsLayer(rotationZ = 2f), visible = 20.dp))

    /** Two rotations that undo each other as matrices don't on the screen: each layer is drawn flat into the next. */
    @Test
    fun jvmAtfUnderTwoOppositeRotations() =
        assertEquals(listOf(null), sizesOfACutTargetUnder(Modifier.graphicsLayer(rotationX = 60f), Modifier.graphicsLayer(rotationX = -60f), visible = 50.dp))

    @Test
    fun jvmAtfUnderAScaledAncestor() =
        assertEquals(listOf(FullSize(60, 90, cut = true)), sizesOfACutTargetUnder(Modifier.graphicsLayer(scaleX = 0.5f, scaleY = 0.75f)))

    @Test
    fun jvmAtfUnderAMovedAncestor() =
        assertEquals(listOf(FullSize(120, 120, cut = true)), sizesOfACutTargetUnder(Modifier.graphicsLayer(translationX = 20f, translationY = 10f)))

    /**
     * Compose keeps the click action of a selected tab or radio button and tells accessibility that it is not clickable
     * (1.12.1, AndroidComposeViewAccessibilityDelegateCompat), so one that is its own label matches no node. Cut, it has no
     * size, and izzy-ds fails the unit when ATF could not judge its contrast. A label in a text of its own has its size.
     */
    @Test
    fun jvmAtfOfACutSelectedTab() {
        var tab by mutableStateOf(Triple(false, Role.Tab, false))
        val row = @Composable {
            val (selected, role, ownText) = tab
            val choice = Modifier.fillMaxWidth().height(80.dp).selectable(selected, role = role) {}
            if (ownText) Box(choice) { BasicText("Label", Modifier.fillMaxSize()) } else BasicText("Label", choice)
        }
        fun label(results: List<AtfResult>) = results.filter { it.check == "TextContrastCheck" && it.id == 4 && it.elementAgainstScrollableEdge }
            .also { println("izzy-ds capability tab $tab: $it") }.map { it.elementFullSize }.toSet()
        val first = label(resultsOfARow(30.dp) { row() })
        fun labelOf(selected: Boolean, role: Role, ownText: Boolean = false): Set<FullSize?> {
            tab = Triple(selected, role, ownText)
            compose.waitForIdle()
            return label(runJvmAtf(compose.activity.window.decorView))
        }
        val known = first.single()
        assertEquals("a tab that is not selected has its size", 80 to true, known?.height to known?.cut)
        assertEquals("a selected tab has none", setOf(null), labelOf(selected = true, Role.Tab))
        assertEquals("a selected radio button has none", setOf(null), labelOf(selected = true, Role.RadioButton))
        assertEquals("one that is not selected has", setOf(known), labelOf(selected = false, Role.RadioButton))
        assertEquals("another selected role has", setOf(known), labelOf(selected = true, Role.Checkbox))
        assertEquals("a selected tab's label in a text of its own has", setOf(known), labelOf(selected = true, Role.Tab, ownText = true))
    }

    /**
     * Targets so close that their touch areas overlap: Compose gives accessibility only what is left of each, so no node
     * has ATF's bounds and no size is recorded. izzy-ds then fails such a target at a scrollable edge. The last row on the
     * screen has its size: the row that would overlap it is not there yet, so nothing says that it will.
     */
    @Test
    fun jvmAtfInADenseList() {
        compose.setContent {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
                repeat(100) { Box(Modifier.fillMaxWidth().height(20.dp).clickable {}) } // test input
            }
        }
        compose.waitForIdle()
        val small = runJvmAtf(compose.activity.window.decorView).filter { it.check == "TouchTargetSizeCheck" && it.id in 3..5 }
        small.forEach { println("izzy-ds capability dense: $it") }
        assertTrue("ATF finds the rows too small, saw $small", small.size > 2)
        assertTrue("no row a neighbour overlaps has a size the kit can be sure of, saw $small", small.dropLast(1).all { it.elementFullSize == null })
        assertEquals("the last row has its own, saw $small", true, small.last().elementFullSize?.cut)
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
