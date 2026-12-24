package agency.izzy.ds.kit

/**
 * The Kotlin side of izzy-ds's render matrix (`izzy-ds-render-matrix.json`, `src/adapters/android/tokens/matrix.ts`) and
 * of one rendered unit's result (`src/adapters/android/render-results.ts`), with the same field names. The JSON format is
 * described in izzy-ds's `test/fixtures/android/rendered/example/README.md`.
 */
data class RenderConfig(val brand: String, val appearance: String, val direction: String, val textSize: String, val locale: String)

data class MatrixConfig(
    val key: String,
    val config: RenderConfig,
    val qualifier: String,
    val fontScale: Double,
    val night: Boolean,
    val tiers: List<String>,
    val screenshotEngine: String,
)

data class RenderMatrix(
    val version: Int,
    val defaultBrand: String,
    val brands: List<String>,
    val appearances: List<String>,
    val configs: List<MatrixConfig>,
)

/** Roborazzi's verdict on a capture, copied from its `CaptureResult`; paths as Roborazzi reports them. */
data class RoborazziVerdict(val type: String, val diffPercentage: Double?, val golden: String?, val actual: String?, val compare: String?)

/** This run's capture, [path] relative to the run folder; [roborazzi] is null on the emulator. */
data class ScreenshotRecord(val path: String, val roborazzi: RoborazziVerdict?)

/**
 * One rendered unit: a component state in one matrix configuration. [a11y], [a11yCompleted] and [a11yChecksRun] are null
 * together, when ATF did not run; [error] is the throwable's text when rendering failed. Serialised by [resultJson] with
 * `"version": 1`.
 */
data class RenderUnitResult(
    val run: String,
    val engine: String,
    val component: String,
    val state: String,
    val matrixKey: String,
    val screenshot: ScreenshotRecord?,
    val a11y: List<AtfResult>?,
    val a11yCompleted: Boolean?,
    val a11yChecksRun: Int?,
    val pseudoApplied: Boolean?,
    val error: String?,
)
