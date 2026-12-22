package agency.izzy.ds.kit

import androidx.test.services.storage.TestStorage
import com.google.android.apps.common.testing.accessibility.framework.integrations.espresso.AccessibilityValidator

/**
 * The validator every emulator run gives `enableAccessibilityChecks`: checks from the root view, never throws for a
 * result, and hands every result (`ERROR`, `WARNING`, `INFO` and the rest) to [collector] through its listener.
 */
fun izzyValidator(collector: MutableList<AtfResult>): AccessibilityValidator =
    AccessibilityValidator()
        .setRunChecksFromRootView(true)
        .setThrowExceptionFor(null)
        .addCheckListener(
            AccessibilityValidator.AccessibilityCheckListener { _, results -> results.mapTo(collector) { it.toAtfResult() } },
        )

/**
 * Writes [bytes] to [relativePath] in the test storage service's output folder, which the connected run pulls into
 * the module's `build/outputs/connected_android_test_additional_output/`.
 */
fun writeTestOutput(relativePath: String, bytes: ByteArray) {
    TestStorage().openOutputFile(relativePath).use { it.write(bytes) }
}
