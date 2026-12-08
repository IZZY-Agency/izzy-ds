// test input: the kit's gallery activity under Robolectric, with the generated bridge's shape (P07, P17).
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.IzzyDsGalleryActivity
import android.content.Intent
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Initialising this class would set a system property; the gallery must never initialise it. */
object NotAGallery {
    init {
        System.setProperty("izzyds.fixture.initialised", "true")
    }
}

/** The superclass [WithoutClass] takes away from [LostSuperclassGallery]. */
open class MissingBase

object LostSuperclassGallery : MissingBase()

/**
 * The class loader of an app that lacks [missing], as after a compileOnly dependency: it defines [defined] itself, so
 * the JVM asks it for the superclass and raises its own NoClassDefFoundError.
 */
class WithoutClass(parent: ClassLoader, private val defined: String, private val missing: String) : ClassLoader(parent) {
    override fun loadClass(name: String, resolve: Boolean): Class<*> {
        if (name == missing) throw ClassNotFoundException(name)
        if (name != defined) return super.loadClass(name, resolve)
        val bytes = parent.getResourceAsStream(name.replace('.', '/') + ".class")!!.use { it.readBytes() }
        return defineClass(name, bytes, 0, bytes.size)
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class GalleryActivityTest {
    @get:Rule
    val compose = createEmptyComposeRule()

    private val valid = mapOf("izzyds.component" to "fixture-card", "izzyds.state" to "default", "izzyds.brand" to "izzy", "izzyds.appearance" to "light")

    private fun shows(text: String, vararg changes: Pair<String, String?>) {
        val extras = valid.toMutableMap<String, String?>().apply { changes.forEach { (k, v) -> put(k, v) } }
        val intent = Intent(ApplicationProvider.getApplicationContext(), IzzyDsGalleryActivity::class.java)
        extras.forEach { (k, v) -> if (v != null) intent.putExtra(k, v) }
        ActivityScenario.launch<IzzyDsGalleryActivity>(intent).use {
            compose.onNodeWithText(text).assertExists()
        }
    }

    @Test fun aValidEntry() = shows("fixture card")

    @Test fun anUnknownBrand() = shows("izzy-ds gallery: izzyds.brand: the generated theme has no brand \"nope\"", "izzyds.brand" to "nope")

    @Test fun anUnknownAppearance() =
        shows("izzy-ds gallery: izzyds.appearance: the generated theme has no appearance \"dusk\"", "izzyds.appearance" to "dusk")

    @Test fun anUnknownComponent() = shows("izzy-ds gallery: izzyds.component: the gallery has no component \"nope\"", "izzyds.component" to "nope")

    @Test fun anUnknownState() =
        shows("izzy-ds gallery: izzyds.state: the gallery has no state \"nope\" of component \"fixture-card\"", "izzyds.state" to "nope")

    @Test fun aMissingSelector() = shows("izzy-ds gallery: the extra izzyds.brand is missing", "izzyds.brand" to null)

    @Test
    fun aClassThatIsNotAGalleryIsNeverInitialised() {
        val (gallery, error) = IzzyDsGalleryActivity.galleryFrom("agency.izzy.ds.fixture.NotAGallery", javaClass.classLoader!!)
        assertNull(gallery)
        assertEquals("izzyds.gallery names agency.izzy.ds.fixture.NotAGallery, which does not implement DsGallery", error)
        assertNull(System.getProperty("izzyds.fixture.initialised"))
    }

    @Test
    fun aClassWhoseSuperclassIsMissingIsAnErrorNotACrash() {
        val name = "agency.izzy.ds.fixture.LostSuperclassGallery"
        val loader = WithoutClass(javaClass.classLoader!!, name, "agency.izzy.ds.fixture.MissingBase")
        val (gallery, error) = IzzyDsGalleryActivity.galleryFrom(name, loader)
        assertNull(gallery)
        assertEquals(
            "izzyds.gallery names $name, which can't be loaded: java.lang.NoClassDefFoundError: agency/izzy/ds/fixture/MissingBase",
            error,
        )
    }
}
