package agency.izzy.ds.kit

import android.content.ComponentName
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.annotation.VisibleForTesting
import androidx.compose.foundation.layout.Box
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
 * An unknown entry finishes the activity with a log line naming it. Debug builds only.
 */
class IzzyDsGalleryActivity : ComponentActivity() {
    companion object {
        private const val TAG = "IzzyDsGallery"

        @VisibleForTesting
        var contentWrapper: DsContentWrapper = { it() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val component = intent.getStringExtra("izzyds.component")
        val state = intent.getStringExtra("izzyds.state")
        val brand = intent.getStringExtra("izzyds.brand")
        val appearance = intent.getStringExtra("izzyds.appearance")
        if (brand == null || appearance == null) {
            Log.e(TAG, "izzy-ds gallery: the extras izzyds.brand and izzyds.appearance are required (component $component, state $state)")
            finish()
            return
        }
        val gallery = loadGallery() ?: run {
            finish()
            return
        }
        val entry = gallery.entries.firstOrNull { it.component == component && it.state == state }
        if (entry == null) {
            Log.e(TAG, "izzy-ds gallery: no entry for component $component, state $state")
            finish()
            return
        }
        setContent {
            contentWrapper {
                IzzyDsThemeBridge.Provide(brand, appearance) {
                    Box(Modifier.semantics { testTagsAsResourceId = true }) {
                        entry.content()
                    }
                }
            }
        }
    }

    private fun loadGallery(): DsGallery? {
        val name = ComponentName(this, javaClass)
        val info = if (Build.VERSION.SDK_INT >= 33) {
            packageManager.getActivityInfo(name, PackageManager.ComponentInfoFlags.of(PackageManager.GET_META_DATA.toLong()))
        } else {
            @Suppress("DEPRECATION")
            packageManager.getActivityInfo(name, PackageManager.GET_META_DATA)
        }
        val className = info.metaData?.getString("izzyds.gallery")
        if (className == null) {
            Log.e(TAG, "izzy-ds gallery: the activity has no izzyds.gallery meta-data")
            return null
        }
        val instance = runCatching { Class.forName(className).getField("INSTANCE").get(null) }.getOrNull()
        if (instance !is DsGallery) {
            Log.e(TAG, "izzy-ds gallery: izzyds.gallery names $className, which is not a Kotlin object implementing DsGallery")
            return null
        }
        return instance
    }
}
