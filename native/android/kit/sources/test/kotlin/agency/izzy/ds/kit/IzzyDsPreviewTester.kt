package agency.izzy.ds.kit

import agency.izzy.ds.generated.IzzyDsThemeBridge
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.view.View
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.LayoutDirection
import com.github.takahirom.roborazzi.AndroidComposePreviewTester
import com.github.takahirom.roborazzi.CaptureResult
import com.github.takahirom.roborazzi.ComposePreviewTester
import com.github.takahirom.roborazzi.ComposePreviewTester.TestParameter.JUnit4TestParameter.AndroidPreviewJUnit4TestParameter
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.InternalRoborazziApi
import com.github.takahirom.roborazzi.RoborazziComposeCaptureOption
import com.github.takahirom.roborazzi.RoborazziOptions
import com.github.takahirom.roborazzi.RoborazziTaskType
import com.github.takahirom.roborazzi.captureRoboImage
import com.github.takahirom.roborazzi.fetchRobolectricWindowRoots
import sergio.sastre.composable.preview.scanner.android.AndroidComposablePreviewScanner
import sergio.sastre.composable.preview.scanner.android.AndroidPreviewInfo
import sergio.sastre.composable.preview.scanner.core.preview.ComposablePreview
import java.io.File
import java.util.Locale

/**
 * izzy-ds's JVM preview tester (Plan 6 Task 22), run by Roborazzi's generated preview tests in a JVM run of the rendered
 * stage (`compareRoborazzi<Variant> -Pizzyds.run=<id>`).
 *
 * It renders every `@DsState` preview whose name is a configuration of the run's matrix selection (`@DsMatrix` names each
 * one by its key) and whose screenshot engine is `jvm`, in the configuration's brand and appearance through the
 * generated `IzzyDsThemeBridge`; the preview's own `@Preview` gives the locale, the night mode and the font scale. For
 * each it writes one result in izzy-ds's format under `<izzyds.out>/<izzyds.run>/`, and everything else of the capture in
 * that folder too (goldens are read, never written by a comparing run): Roborazzi's verdict and a copy of the
 * capture, ATF's results when `izzyds.a11y` is `jvm`, whether a pseudo-locale applied, or the error that stopped it. A
 * preview that takes a configuration's name and renders with other settings is refused with such an error. A unit that
 * throws is written with its error and does not fail the test: izzy-ds judges the file.
 *
 * Roborazzi's `AndroidComposePreviewTester` is final, so this tester delegates to it and captures through its own
 * capturer. Roborazzi 1.77.0 creates the tester with no argument, once to list the previews and once per test.
 */
@OptIn(ExperimentalRoborazziApi::class)
class IzzyDsPreviewTester : ComposePreviewTester<AndroidPreviewJUnit4TestParameter> {
    private val delegate = AndroidComposePreviewTester(capturer = AndroidComposePreviewTester.Capturer { capture(it) })
    private var current: UnitCapture? = null

    override fun options(): ComposePreviewTester.Options = delegate.options()

    /**
     * The previews this run renders. Robolectric's parameterized runner asks for them twice: once outside its sandbox,
     * where nothing of Android runs, and once inside it. The run's plan and gallery are written by the kit's
     * [IzzyDsRunStartTest], which is in the run whatever the number of previews selected: with none, this runner never
     * enters the sandbox.
     */
    override fun testParameters(): List<AndroidPreviewJUnit4TestParameter> {
        val options = options()
        val lifecycle = options.testLifecycleOptions as ComposePreviewTester.Options.JUnit4TestLifecycleOptions
        val kept = selectedPreviews(RunSettings.current(), options.scanOptions.packages, options.scanOptions.includePrivatePreviews)
        return kept.map { AndroidPreviewJUnit4TestParameter(composeTestRuleFactory = { lifecycle.composeRuleFactory() }, preview = it) }
    }

    override fun test(testParameter: AndroidPreviewJUnit4TestParameter) {
        val run = RunSettings.current()
        val (component, state, key) = unitOf(testParameter.preview)
        val unit = UnitCapture(component, state, run.configs().getValue(key))
        current = unit
        try {
            safeSegment(component)
            safeSegment(state)
            delegate.test(testParameter)
        } catch (t: Throwable) {
            unit.error = describe(t)
        } finally {
            current = null
        }
        val dir = run.runDir ?: return // a run without izzyds.out renders but keeps nothing
        val shot = try {
            unit.verdict?.let { copyCapture(dir, unit, it) }
        } catch (e: java.io.IOException) {
            unit.error = unit.error ?: describe(e)
            null
        }
        writeResult(
            dir,
            RenderUnitResult(
                run = run.run!!, engine = "jvm", component = component, state = state, matrixKey = key,
                screenshot = shot, a11y = unit.a11y, a11yCompleted = unit.a11y?.let { unit.a11yCompleted },
                a11yChecksRun = unit.a11y?.let { unit.a11yChecksRun }, pseudoApplied = unit.pseudoApplied, error = unit.error,
            ),
        )
    }

    private fun capture(parameter: AndroidComposePreviewTester.CaptureParameter) {
        val unit = checkNotNull(current) { "izzy-ds: a capture outside a test" }
        val run = RunSettings.current()
        val golden = File(run.screenshots, "${unit.component}/${unit.state}/${unit.config.key}.png")
        val default = RoborazziOptions.CaptureResultReporter.DefaultCaptureResultReporter()
        val reporter = object : RoborazziOptions.CaptureResultReporter {
            override fun report(captureResult: CaptureResult, roborazziTaskType: RoborazziTaskType) {
                unit.verdict = captureResult.toVerdict()
                // Roborazzi's own report file of the capture goes into the module's build folder: a run that keeps its
                // results writes in its own folder only, and has them in its result files.
                if (run.runDir == null) default.report(captureResult, roborazziTaskType)
            }
        }
        val compare = parameter.roborazziOptions.compareOptions
        val pictures = run.runDir?.let { File(it, "compare") } ?: File(compare.outputDirectoryPath, "izzy-ds")
        val options = parameter.roborazziOptions.copy(
            reportOptions = RoborazziOptions.ReportOptions(captureResultReporter = reporter),
            // Roborazzi names a golden's _actual and _compare images by the golden's file name alone when the golden lies
            // outside its compare folder: one folder per component state keeps two states' images apart.
            compareOptions = compare.copy(outputDirectoryPath = File(pictures, "${unit.component}/${unit.state}").path),
        )
        var view: View? = null
        var seenSettings: Map<String, String>? = null
        val wantedSettings = settingsOf(unit.config)
        val aroundCapture = object : RoborazziComposeCaptureOption {
            override fun beforeCapture() {
                val seen = checkNotNull(seenSettings) { "izzy-ds: the preview's settings were not seen" }
                val differs = wantedSettings.filter { (setting, wanted) -> seen[setting] != wanted }
                check(differs.isEmpty()) {
                    val key = unit.config.key
                    val list = differs.entries.mapIndexed { i, (setting, wanted) -> "$setting ${seen[setting]} where ${if (i == 0) "$key has" else "it has"} $wanted" }
                    "izzy-ds: ${parameter.preview.methodName} renders with ${list.joinToString()}; a preview named after a " +
                        "configuration needs its settings: annotate it with @DsMatrix"
                }
            }

            override fun afterCapture() {
                if (seenSettings != wantedSettings) return // refused before the capture
                val root = checkNotNull(view) { "izzy-ds: the preview's view was not seen" }.rootView
                unit.pseudoApplied = pseudoApplied(root.context, unit.config.config.locale)
                if (run.a11y == "jvm") {
                    val atf = runJvmAtfInWindows(root, windowRoots())
                    unit.a11y = atf.results
                    unit.a11yCompleted = atf.completed
                    unit.a11yChecksRun = atf.checksRun
                }
            }
        }
        val composeOptions = parameter.roborazziComposeOptions.builder().addOption(aroundCapture).build()
        val config = unit.config.config
        captureRoboImage(file = golden, roborazziOptions = options, roborazziComposeOptions = composeOptions) {
            val seen = LocalView.current
            // What the preview renders with, read where it renders: its @Preview's settings as Roborazzi applied them.
            val settings = settingsOf(LocalConfiguration.current, LocalLayoutDirection.current)
            SideEffect {
                view = seen
                seenSettings = settings
            }
            IzzyDsThemeBridge.Provide(config.brand, config.appearance) { parameter.preview() }
        }
    }

    /** What one unit's capture found, filled while Roborazzi captures it. */
    private class UnitCapture(val component: String, val state: String, val config: MatrixConfig) {
        var verdict: RoborazziVerdict? = null
        var a11y: List<AtfResult>? = null
        var a11yCompleted: Boolean? = null
        var a11yChecksRun: Int? = null
        var pseudoApplied: Boolean? = null
        var error: String? = null
    }

    /** The run's `izzyds.*` system properties (the kit's plugin passes them to the test JVM of a run). */
    private class RunSettings(
        val run: String?,
        val runDir: File?,
        val tier: String,
        val components: Set<String>,
        val brands: List<String>,
        val a11y: String,
        val matrix: String,
        val screenshots: File,
    ) {
        /** The selected configurations rendered on the JVM, by key. */
        fun configs(): Map<String, MatrixConfig> =
            selectConfigs(readMatrix(matrix), tier, brands).filter { it.screenshotEngine == "jvm" }.associateBy { it.key }

        companion object {
            fun current(): RunSettings {
                fun list(key: String) = System.getProperty(key).orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }
                val run = System.getProperty("izzyds.run")?.takeIf { it.isNotEmpty() }
                val out = System.getProperty("izzyds.out")?.takeIf { it.isNotEmpty() }
                return RunSettings(
                    run = run,
                    runDir = if (run != null && out != null) File(out, run) else null,
                    tier = System.getProperty("izzyds.tier")?.takeIf { it.isNotEmpty() } ?: "pr",
                    components = list("izzyds.components").toSet(),
                    brands = list("izzyds.brands"),
                    a11y = System.getProperty("izzyds.a11y").orEmpty(),
                    matrix = checkNotNull(System.getProperty("izzyds.matrix")) { "izzy-ds: a JVM run passes izzyds.matrix; is agency.izzy.ds.android applied?" },
                    screenshots = File(checkNotNull(System.getProperty("izzyds.screenshots")) { "izzy-ds: a JVM run passes izzyds.screenshots" }),
                )
            }
        }
    }

    internal companion object {
        private const val CANARY = "izzy_ds_pseudo_canary"
        private const val PREVIEW_ANNOTATION = "androidx.compose.ui.tooling.preview.Preview"
        private const val MAX_SEGMENT = 255 // bytes; the names SEGMENT allows are ASCII, so characters too
        private val SEGMENT = Regex("[A-Za-z0-9][A-Za-z0-9._-]*")

        /**
         * The `@DsState` previews of the run's selection: a configuration of the matrix's selection rendered on the JVM,
         * and a component of `izzyds.components` when it names any. Two previews of one unit stop the run, and so do two
         * names that differ only in case, in the selection or not.
         */
        private fun selectedPreviews(run: RunSettings, packages: List<String>, includePrivate: Boolean): List<ComposablePreview<AndroidPreviewInfo>> {
            val configs = run.configs()
            requirePreviewAnnotation()
            val scanner = AndroidComposablePreviewScanner()
                .scanPackageTrees(*packages.toTypedArray())
                .let { if (includePrivate) it.includePrivatePreviews() else it }
            val found = scanner.getPreviews().filter { dsStateOf(it) != null }
            // every one of them, whatever this run renders: a run of the others keeps its goldens in the same folders
            requireNamesApartWithoutCase(found.map { unitOf(it) })
            val kept = found.filter { preview ->
                val (component, _, key) = unitOf(preview)
                (run.components.isEmpty() || component in run.components) && key in configs
            }
            val twice = kept.map { unitOf(it) }.groupBy { it }.filterValues { it.size > 1 }.keys
            check(twice.isEmpty()) {
                "izzy-ds: two previews render the same unit (component, state, configuration): ${twice.joinToString()}; give each @DsState one @DsMatrix preview"
            }
            return kept
        }

        /**
         * Writes the run's plan (the units its previews render, none when it selects none) and the app's gallery list into
         * `<izzyds.out>/<izzyds.run>/`; outside a run that keeps its results it does nothing. The packages are the
         * plugin's `izzyds.previewPackages`, the ones Roborazzi scans; private previews count, as the plugin sets it.
         */
        fun writeRunStartOfThisRun(app: Context) {
            val run = RunSettings.current()
            val dir = run.runDir ?: return
            val packages = System.getProperty("izzyds.previewPackages").orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }
            check(packages.isNotEmpty()) { "izzy-ds: a JVM run passes izzyds.previewPackages; is agency.izzy.ds.android applied?" }
            val units = selectedPreviews(run, packages, includePrivate = true).map { unitOf(it) }
            writeRunStart(dir, checkNotNull(run.run), "jvm", units, galleryOf(app))
        }

        fun unitOf(preview: ComposablePreview<AndroidPreviewInfo>): Triple<String, String, String> {
            val state = checkNotNull(dsStateOf(preview)) { "izzy-ds: ${preview.methodName} has no @DsState" }
            return Triple(state.component, state.state, preview.previewInfo.name)
        }

        /**
         * The preview function's `@DsState`, read from its method as Roborazzi reads its own preview options. Not the
         * scanner's `getAnnotation`: that inline function is built for JVM 17 and can't be inlined into an app's tests
         * built for an older target.
         */
        fun dsStateOf(preview: ComposablePreview<AndroidPreviewInfo>): DsState? =
            Class.forName(preview.declaringClass).declaredMethods
                .filter { it.name == preview.methodName }
                .firstNotNullOfOrNull { it.getAnnotation(DsState::class.java) }

        /**
         * The preview scanner reads `@Preview` by loading its class and finds no preview, in silence, when it can't: the
         * run stops instead. The kit's plugin puts the library on the unit test's runtime classpath of a JVM run.
         */
        fun requirePreviewAnnotation() {
            try {
                Class.forName(PREVIEW_ANNOTATION)
            } catch (_: ClassNotFoundException) {
                throw IllegalStateException(
                    "izzy-ds: $PREVIEW_ANNOTATION is not on the unit test's runtime classpath, so no @DsMatrix preview " +
                        "can be found; the kit's plugin adds androidx.compose.ui:ui-tooling-preview to testDebugRuntimeOnly " +
                        "in a JVM run: is agency.izzy.ds.android applied, and does the build exclude that library?",
                )
            }
        }

        /**
         * Component and state name folders of the goldens. Two that differ only in case are one folder on macOS and
         * Windows and two on Linux, so a golden recorded on one is missing or another state's on the other.
         */
        private fun requireNamesApartWithoutCase(units: List<Triple<String, String, String>>) {
            fun clashes(names: List<String>) = names.distinct().groupBy { it.lowercase(Locale.ROOT) }.values.filter { it.size > 1 }.map { it.sorted().joinToString() }
            val clashes = clashes(units.map { it.first }).map { "component $it" } +
                units.groupBy { it.first }.flatMap { (_, of) -> clashes(of.map { "${it.first}/${it.second}" }) }.map { "state $it" }
            check(clashes.isEmpty()) {
                "izzy-ds: names that differ only in case share a folder of the goldens on macOS and Windows: ${clashes.joinToString("; ")}; rename one of each"
            }
        }

        /** A component or state name becomes a folder of the goldens: one plain path segment, no longer than a folder's name can be. */
        fun safeSegment(name: String) {
            val bytes = name.toByteArray().size
            require(bytes <= MAX_SEGMENT) { "izzy-ds: \"${name.take(40)}…\" can't name a folder of the goldens: it is $bytes bytes long, and a folder's name has at most $MAX_SEGMENT" }
            require(SEGMENT.matches(name) && name != "." && name != "..") { "izzy-ds: \"$name\" can't name a folder of the goldens; use letters, digits, '.', '_' and '-'" }
        }

        /**
         * The settings a preview must render with to be [config]: all of a configuration but what the theme bridge gives.
         * The locale is what the configuration's qualifier stands for, which is what `@DsMatrix` gives `@Preview`: an
         * Android qualifier holds no extension, so `ar-EG-u-nu-latn`, `b+ar+EG`, renders as `ar-EG`. Locales are compared by
         * language, script and region: Robolectric 4.17 leaves a qualifier's variant out of the locale it renders with
         * (`b+sl+IT+nedis` renders as `sl-IT`). So two previews that differ only in a variant or an extension are not told
         * apart here. That is safe: the generator writes one preview per configuration, named by its key, and the key holds
         * the full tag, which stays the configuration's identity.
         */
        private fun settingsOf(config: MatrixConfig): Map<String, String> = settings(
            localeOf(config.qualifier), config.config.direction, config.fontScale.toFloat(), config.night,
        )

        private fun settingsOf(seen: Configuration, direction: LayoutDirection): Map<String, String> = settings(
            seen.locales[0], if (direction == LayoutDirection.Rtl) "rtl" else "ltr", seen.fontScale,
            seen.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES,
        )

        /** The locale of a qualifier in either of its forms: `fr`, `fr-rCA` or `b+zh+Hant+TW`. */
        private fun localeOf(qualifier: String): Locale =
            Locale.forLanguageTag(if (qualifier.startsWith("b+")) qualifier.drop(2).replace('+', '-') else qualifier.replace("-r", "-"))

        private fun settings(locale: Locale, direction: String, fontScale: Float, night: Boolean): Map<String, String> = mapOf(
            "locale" to listOf(locale.language, locale.script, locale.country).filter { it.isNotEmpty() }.joinToString("-"),
            "direction" to direction, "font scale" to fontScale.toString(), "night mode" to if (night) "on" else "off",
        )

        /**
         * The root view of every window on the screen, a dialog's and a popup's among them: the list Roborazzi's picture is
         * made from (`captureScreenIfMultipleWindows`), empty when it can't read it.
         */
        @OptIn(InternalRoborazziApi::class)
        private fun windowRoots(): List<View> = fetchRobolectricWindowRoots().map { it.decorView }

        /** The app's gallery entries: the object the gallery activity's `izzyds.gallery` meta-data names. */
        fun galleryOf(app: Context): List<Pair<String, String>> {
            @Suppress("DEPRECATION") // the int-flags overload: Robolectric 4.17 lacks the ComponentInfoFlags one
            val info = app.packageManager.getActivityInfo(ComponentName(app, IzzyDsGalleryActivity::class.java), PackageManager.GET_META_DATA)
            val className = checkNotNull(info.metaData?.getString("izzyds.gallery")) { "izzy-ds: the gallery activity has no izzyds.gallery meta-data" }
            val (gallery, problem) = IzzyDsGalleryActivity.galleryFrom(className, app.classLoader)
            return checkNotNull(gallery) { "izzy-ds: $problem" }.entries.map { it.component to it.state }
        }

        /** For a pseudo-locale key, whether the app's resources resolved it (the kit's canary string); null otherwise. */
        fun pseudoApplied(context: Context, locale: String): Boolean? {
            if (locale != "en-XA" && locale != "ar-XB") return null
            val id = context.resources.getIdentifier(CANARY, "string", context.packageName)
            if (id == 0) return false
            val seen = context.getString(id)
            return if (locale == "en-XA") seen.startsWith("[") && seen.any { it.code > 0x7F } else seen.any { it == '\u202E' }
        }

        /**
         * Roborazzi 1.77.0's `diffPercentage` is a fraction, for all its name (`pixelDifferences.toFloat() / pixelCount`);
         * the result's is in percent. The float's own decimal digits are moved, so 0.035 gives 3.5.
         */
        private fun percentOf(fraction: Float): Double = fraction.toString().toBigDecimal().movePointRight(2).toDouble()

        @OptIn(ExperimentalRoborazziApi::class)
        fun CaptureResult.toVerdict(): RoborazziVerdict = RoborazziVerdict(
            type = type,
            diffPercentage = (this as? CaptureResult.Changed)?.diffPercentage?.takeIf { it.isFinite() }?.let { percentOf(it) },
            golden = goldenFile,
            actual = actualFile,
            compare = compareFile,
        )

        /**
         * This run's capture, copied into the run folder as `screenshots/<h>.png`: the `_actual` image Roborazzi wrote
         * for an added or changed capture, the golden for an unchanged one (equal to the capture by Roborazzi's compare)
         * or a recorded one.
         */
        private fun copyCapture(dir: File, unit: UnitCapture, verdict: RoborazziVerdict): ScreenshotRecord? {
            val source = (verdict.actual ?: verdict.golden)?.let { File(it) } ?: return null
            if (!source.isFile) return null
            val rel = "screenshots/${unitHash(unit.component, unit.state, unit.config.key)}.png"
            writeWhole(File(dir, rel), source.readBytes())
            return ScreenshotRecord(rel, verdict)
        }

        fun describe(t: Throwable): String {
            val causes = generateSequence(t) { it.cause }.take(4).joinToString(" <- ") { "${it::class.java.name}: ${it.message}" }
            val at = t.stackTrace.take(3).joinToString(" ", prefix = " at ") { "${it.className}.${it.methodName}:${it.lineNumber}" }
            return causes + at
        }
    }
}
