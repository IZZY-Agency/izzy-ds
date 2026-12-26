package agency.izzy.ds.kit

import android.view.View
import androidx.test.services.storage.TestStorage
import java.util.Locale

/**
 * Runs every ATF check over [rootView]'s window on the emulator and returns every result; call it on the main thread.
 * [locale] is the configuration's: a device configuration override reaches the composition only, and leaves both the
 * process's default locale, which ATF reads ([withDefaultLocale]), and the view's own resources as the device has them.
 * [names] are those of every window of the unit.
 */
internal fun runEmulatorAtf(rootView: View, locale: Locale, names: ElementNames): List<AtfResult> {
    val collected = mutableListOf<AtfResult>()
    withDefaultLocale(locale) { izzyValidator(collected, ComposeNodes(rootView), names, LiveTree(rootView)).check(rootView) }
    return collected
}

/**
 * Writes [bytes] to [relativePath] in the test storage service's output folder, which the connected run pulls into
 * the module's `build/outputs/connected_android_test_additional_output/`.
 */
fun writeTestOutput(relativePath: String, bytes: ByteArray) {
    TestStorage().openOutputFile(relativePath).use { it.write(bytes) }
}
