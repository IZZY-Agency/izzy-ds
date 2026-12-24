package agency.izzy.ds.kit

import android.content.Intent
import android.graphics.Bitmap
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.inspector.WindowInspector
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.DarkMode
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.LayoutDirection
import androidx.compose.ui.test.Locales
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.then
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.unit.LayoutDirection
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.util.UUID
import org.junit.BeforeClass
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/**
 * izzy-ds's accessibility pass on the emulator (Plan 6 Task 24), run by the rendered stage in CI
 * (`connected<Variant>AndroidTest`, this class alone, with the run's `izzyds.*` runner arguments).
 *
 * It shows every gallery entry of `izzyds.components` (names joined with `:`) in every configuration of the run's matrix selection, in the kit's
 * [IzzyDsGalleryActivity]: the activity applies the brand and the appearance, and a device configuration override the
 * locale, the direction, the font scale and the night mode. For each it writes one result in izzy-ds's format to
 * `izzy-ds/<izzyds.run>/` of the test storage: ATF's results in every window, whether a pseudo-locale applied, a picture
 * when the configuration's screenshot engine is the emulator, or the error that stopped it. A unit that throws is written
 * with its error and does not fail the test: izzy-ds judges the file.
 */
@RunWith(Parameterized::class)
class IzzyDsGalleryA11yTest(@Suppress("unused") private val name: String, private val unit: GalleryUnit) {
    @get:Rule
    val compose = createEmptyComposeRule()

    /** What the composition says it renders with, read where the entry renders. */
    private class Seen(val view: View, val settings: Map<String, String>, val pseudoApplied: Boolean?)

    @Test
    fun audit() {
        var a11y: WindowsAtf? = null
        var pseudo: Boolean? = null
        var shot: ScreenshotRecord? = null
        var error: String? = null
        try {
            show { seen ->
                pseudo = seen.pseudoApplied
                a11y = compose.runOnUiThread {
                    val windows = windowRoots()
                    val names = ElementNames(listOf(seen.view.rootView) + windows)
                    runAtfInWindows(seen.view.rootView, windows, names) { runEmulatorAtf(it, localeOf(unit.config.qualifier), names) }
                }
                if (unit.config.screenshotEngine == "emulator") shot = capture()
            }
        } catch (t: Throwable) {
            error = describe(t)
        }
        val result = RenderUnitResult(
            run = run.id, engine = "emulator", component = unit.component, state = unit.state, matrixKey = unit.config.key,
            screenshot = shot, a11y = a11y?.results, a11yCompleted = a11y?.completed, a11yChecksRun = a11y?.checksRun, textContrast = null,
            pseudoApplied = pseudo, error = error,
        )
        write(resultFileName(unit.component, unit.state, unit.config.key), resultJson(result).toByteArray(Charsets.UTF_8))
    }

    /** Shows the unit in the gallery activity, checks that it renders with its configuration's settings, and runs [block]. */
    private fun show(block: (Seen) -> Unit) {
        var last: Seen? = null
        val app = InstrumentationRegistry.getInstrumentation().targetContext
        IzzyDsGalleryActivity.contentWrapper = { content ->
            DeviceConfigurationOverride(overrideOf(unit.config)) {
                val seen = Seen(
                    LocalView.current,
                    settingsOf(LocalConfiguration.current, LocalLayoutDirection.current),
                    pseudoApplied(LocalResources.current, app.packageName, unit.config.config.locale),
                )
                SideEffect { last = seen }
                content()
            }
        }
        try {
            val intent = Intent(app, IzzyDsGalleryActivity::class.java)
                .putExtra("izzyds.component", unit.component)
                .putExtra("izzyds.state", unit.state)
                .putExtra("izzyds.brand", unit.config.config.brand)
                .putExtra("izzyds.appearance", unit.config.config.appearance)
            ActivityScenario.launch<IzzyDsGalleryActivity>(intent).use {
                compose.waitForIdle()
                // the activity shows its own error screen, without the wrapper, when it refuses a selector
                val seen = checkNotNull(last) { "izzy-ds: the gallery activity did not show ${unit.component}/${unit.state} in ${unit.config.key}; its log (tag IzzyDsGallery) says why" }
                val problem = settingsProblem(unit.config, seen.settings)
                check(problem == null) { "izzy-ds: the gallery entry renders with $problem" }
                block(seen)
            }
        } finally {
            IzzyDsGalleryActivity.contentWrapper = { it() }
        }
    }

    private fun overrideOf(config: MatrixConfig): DeviceConfigurationOverride =
        DeviceConfigurationOverride.Locales(LocaleList(localeOf(config.qualifier).toLanguageTag())) then
            DeviceConfigurationOverride.FontScale(config.fontScale.toFloat()) then
            DeviceConfigurationOverride.DarkMode(config.night) then
            DeviceConfigurationOverride.LayoutDirection(if (config.config.direction == "rtl") LayoutDirection.Rtl else LayoutDirection.Ltr)

    /** This unit's picture: the composition's window, or the whole screen when the entry opened another (a dialog, a popup). */
    private fun capture(): ScreenshotRecord {
        val alone = compose.runOnUiThread { windowRoots().size } == 1
        val bitmap = if (alone) {
            compose.onRoot().captureToImage().asAndroidBitmap()
        } else {
            checkNotNull(InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()) { "izzy-ds: the device gave no picture of its screen" }
        }
        val png = ByteArrayOutputStream()
        check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, png)) { "izzy-ds: the picture could not be written as a PNG" }
        val path = "screenshots/${unitHash(unit.component, unit.state, unit.config.key)}.png"
        write(path, png.toByteArray())
        return ScreenshotRecord(path, roborazzi = null)
    }

    /** The run's `izzyds.*` runner arguments and what it renders: the matrix is in the test APK's assets (the kit's plugin). */
    private class Run(arguments: Bundle) {
        val id = checkNotNull(arguments.getString("izzyds.run")?.takeIf { it.isNotEmpty() }) { "izzy-ds: an emulator run passes izzyds.run" }
        val units: List<GalleryUnit>

        init {
            fun list(key: String) = runnerNames(key, arguments.getString(key))
            val instrumentation = InstrumentationRegistry.getInstrumentation()
            val matrix = parseMatrix(instrumentation.context.assets.open("izzy-ds-render-matrix.json").use { it.readBytes().toString(Charsets.UTF_8) })
            val tier = arguments.getString("izzyds.tier")?.takeIf { it.isNotEmpty() } ?: "pr"
            units = galleryUnits(galleryOf(instrumentation.targetContext), list("izzyds.components").toSet(), selectConfigs(matrix, tier, list("izzyds.brands")))
        }
    }

    companion object {
        private val run by lazy { Run(InstrumentationRegistry.getArguments()) }

        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun units(): List<Array<Any>> = run.units.map { arrayOf("${it.component}/${it.state} ${it.config.key}", it) }

        /** The run's plan, before its first unit: a unit the run then loses is planned and has no result. */
        @JvmStatic
        @BeforeClass
        fun writePlan() {
            val planned = run.units.map { Triple(it.component, it.state, it.config.key) }
            write("planned-${UUID.randomUUID()}.json", plannedJson(run.id, "emulator", planned).toByteArray(Charsets.UTF_8))
        }

        private fun write(path: String, bytes: ByteArray) = writeTestOutput("izzy-ds/${run.id}/$path", bytes)

        /** The root view of every window of the app; call it on the main thread. */
        private fun windowRoots(): List<View> {
            check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) { "izzy-ds: the emulator run needs API 35, this device has ${Build.VERSION.SDK_INT}" }
            return WindowInspector.getGlobalWindowViews()
        }
    }
}
