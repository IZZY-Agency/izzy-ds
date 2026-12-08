package agency.izzy.ds.kit

import android.content.ComponentName
import android.content.pm.PackageManager
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.annotation.VisibleForTesting
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import kotlin.coroutines.EmptyCoroutineContext
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import agency.izzy.ds.generated.IzzyDsThemeBridge

/** Wraps the gallery's content; a test sets it to apply a device configuration. */
typealias DsContentWrapper = @Composable (content: @Composable () -> Unit) -> Unit

/**
 * Shows one gallery entry, in the brand and appearance its extras name: `izzyds.component`, `izzyds.state`,
 * `izzyds.brand`, `izzyds.appearance`. The gallery is the object the activity's `izzyds.gallery` meta-data names.
 * All four selectors are checked before anything of the entry is composed: a missing or unknown one shows an error
 * screen naming the selector and the value, and never throws (P07). Debug builds only.
 */
class IzzyDsGalleryActivity : ComponentActivity() {
    companion object {
        private const val TAG = "IzzyDsGallery"

        @VisibleForTesting
        var contentWrapper: DsContentWrapper = { it() }

        /**
         * The gallery [className] names, or the error to show. The class is loaded without being initialised and must
         * implement [DsGallery] before its `INSTANCE` is read, so a wrong name runs none of its code (P17).
         */
        internal fun galleryFrom(className: String, loader: ClassLoader): Pair<DsGallery?, String?> {
            val (type, isGallery) = try {
                val loaded = Class.forName(className, false, loader)
                loaded to DsGallery::class.java.isAssignableFrom(loaded)
            } catch (e: ClassNotFoundException) {
                return null to "izzyds.gallery names $className, which is not a class of this app"
            } catch (e: LinkageError) {
                // its superclass or an interface is not in the app, as after a compileOnly dependency
                return null to "izzyds.gallery names $className, which can't be loaded: $e"
            }
            if (!isGallery) return null to "izzyds.gallery names $className, which does not implement DsGallery"
            val instance = runCatching { type.getField("INSTANCE").get(null) }.getOrNull() as? DsGallery
                ?: return null to "izzyds.gallery names $className, which is not a Kotlin object"
            return instance to null
        }

        /** The error for these selectors, or null when the gallery and the generated theme accept all four. */
        internal fun selectorError(gallery: DsGallery, component: String?, state: String?, brand: String?, appearance: String?): String? {
            for ((name, value) in listOf("component" to component, "state" to state, "brand" to brand, "appearance" to appearance)) {
                if (value == null) return "the extra izzyds.$name is missing"
            }
            if (gallery.entries.none { it.component == component }) return "izzyds.component: the gallery has no component ${quote(component!!)}"
            if (gallery.entries.none { it.component == component && it.state == state }) {
                return "izzyds.state: the gallery has no state ${quote(state!!)} of component ${quote(component!!)}"
            }
            val rejected = themeRejects(brand!!, appearance!!) ?: return null
            // The generated ids' fromId says which enum refused the value ("Unknown DsBrand id: …").
            return when {
                "DsBrand" in rejected -> "izzyds.brand: the generated theme has no brand ${quote(brand)}"
                "DsAppearance" in rejected -> "izzyds.appearance: the generated theme has no appearance ${quote(appearance)}"
                else -> "izzyds.brand ${quote(brand)} / izzyds.appearance ${quote(appearance)}: $rejected"
            }
        }

        private fun quote(value: String) = "\"" + value + "\""

        // The generated bridge is the only symbol of the generated theme the kit knows, and it checks the ids during
        // composition. A composition of the bridge alone, with nothing to draw, asks it before the screen is composed.
        private fun themeRejects(brand: String, appearance: String): String? {
            val recomposer = Recomposer(EmptyCoroutineContext)
            val composition = Composition(NothingApplier, recomposer)
            return try {
                composition.setContent { IzzyDsThemeBridge.Provide(brand, appearance) {} }
                null
            } catch (e: IllegalArgumentException) {
                e.message ?: e.toString()
            } finally {
                runCatching { composition.dispose() }
                recomposer.cancel()
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val component = intent.getStringExtra("izzyds.component")
        val state = intent.getStringExtra("izzyds.state")
        val brand = intent.getStringExtra("izzyds.brand")
        val appearance = intent.getStringExtra("izzyds.appearance")
        val (gallery, galleryError) = loadGallery()
        val error = galleryError ?: selectorError(gallery!!, component, state, brand, appearance)
        if (error != null) {
            Log.e(TAG, "izzy-ds gallery: $error")
            setContent { BasicText("izzy-ds gallery: $error", Modifier.semantics { testTagsAsResourceId = true }) }
            return
        }
        val entry = gallery!!.entries.first { it.component == component && it.state == state }
        setContent {
            contentWrapper {
                IzzyDsThemeBridge.Provide(brand!!, appearance!!) {
                    Box(Modifier.semantics { testTagsAsResourceId = true }) {
                        entry.content()
                    }
                }
            }
        }
    }

    private fun loadGallery(): Pair<DsGallery?, String?> {
        val name = ComponentName(this, javaClass)
        // The int-flags overload on every level: Robolectric 4.17 (the JVM render) does not support the
        // ComponentInfoFlags one, and the int one still works on devices.
        @Suppress("DEPRECATION")
        val info = packageManager.getActivityInfo(name, PackageManager.GET_META_DATA)
        val className = info.metaData?.getString("izzyds.gallery") ?: return null to "the activity has no izzyds.gallery meta-data"
        return galleryFrom(className, classLoader)
    }
}

/** An applier for a composition that draws nothing: the bridge's id check is all it runs. */
private object NothingApplier : AbstractApplier<Unit>(Unit) {
    override fun insertTopDown(index: Int, instance: Unit) = Unit
    override fun insertBottomUp(index: Int, instance: Unit) = Unit
    override fun remove(index: Int, count: Int) = Unit
    override fun move(from: Int, to: Int, count: Int) = Unit
    override fun onClear() = Unit
}
