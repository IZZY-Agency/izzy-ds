package agency.izzy.ds.kit

import android.os.Build
import android.view.View
import org.robolectric.shadows.ShadowBuild

private const val ROBOLECTRIC_FINGERPRINT = "robolectric"

/**
 * Runs every ATF check over the hierarchy of [rootView]'s root under Robolectric and returns every result (`ERROR`,
 * `WARNING`, `INFO` and the rest) from the validator's listener. Nothing is thrown for a result.
 *
 * ATF 4.1.1 builds the hierarchy from views alone when `Build.FINGERPRINT` is `robolectric`
 * (`AccessibilityHierarchyAndroid.BuilderAndroid.build`), and that hierarchy has none of Compose's semantics nodes.
 * So, like roborazzi-accessibility-check 1.77.0 (`RoborazziATFAccessibilityChecker.kt`,
 * `whileAvoidingRobolectricFingerprint`), the fingerprint reads `roborazzi` while the checks run, and the earlier one
 * is put back afterwards.
 *
 * The swap is load-bearing. Seen in Plan 6 Task 19's probe: without it ATF still lists a 30 dp clickable Compose `Box`
 * as an element but reports its `TouchTargetSizeCheck` as `NOT_RUN` ("This view is not clickable."); with it the same
 * box gives the `ERROR` ("This item's size is 30dp x 30dp…") that [IzzyDsJvmCapabilityTest.jvmAtf] asserts.
 *
 * Robolectric's qualifiers leave the JVM's default locale as the machine has it, and ATF reads that one: the checks run
 * with the locale of [rootView]'s resources as the default ([withDefaultLocale]). [names] are those of every window of the
 * unit.
 */
fun runJvmAtf(rootView: View, names: ElementNames = ElementNames(listOf(rootView))): List<AtfResult> {
    val collected = mutableListOf<AtfResult>()
    val prior = Build.FINGERPRINT
    try {
        if (prior == ROBOLECTRIC_FINGERPRINT) ShadowBuild.setFingerprint("roborazzi")
        withDefaultLocale(rootView.resources.configuration.locales[0]) {
            izzyValidator(collected, ComposeNodes(rootView), names, LiveTree(rootView)).check(rootView)
        }
    } finally {
        if (prior == ROBOLECTRIC_FINGERPRINT) ShadowBuild.setFingerprint(prior)
    }
    return collected
}

/** [runAtfInWindows] with [runJvmAtf]: every window of a preview in a JVM run. */
internal fun runJvmAtfInWindows(root: View, windows: List<View>): WindowsAtf {
    val names = ElementNames(listOf(root) + windows)
    return runAtfInWindows(root, windows, names) { runJvmAtf(it, names) }
}
