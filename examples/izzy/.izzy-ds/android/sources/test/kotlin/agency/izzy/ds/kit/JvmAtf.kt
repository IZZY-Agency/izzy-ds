package agency.izzy.ds.kit

import android.os.Build
import android.view.View
import com.google.android.apps.common.testing.accessibility.framework.integrations.espresso.AccessibilityValidator
import java.util.Locale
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
 * ATF reads the JVM's default locale to decide whether its English-only link check (`LinkPurposeUnclearCheck`) runs, and
 * Robolectric's qualifiers leave that locale as the machine has it. So while the checks run the default is the locale of
 * [rootView]'s resources, and the earlier ones (the general, the display and the format default) are put back afterwards.
 */
fun runJvmAtf(rootView: View): List<AtfResult> {
    val collected = mutableListOf<AtfResult>()
    val prior = Build.FINGERPRINT
    val priorLocale = Locale.getDefault()
    val priorOf = Locale.Category.values().associateWith { Locale.getDefault(it) }
    try {
        if (prior == ROBOLECTRIC_FINGERPRINT) ShadowBuild.setFingerprint("roborazzi")
        Locale.setDefault(rootView.resources.configuration.locales[0])
        AccessibilityValidator()
            .setRunChecksFromRootView(true)
            .setThrowExceptionFor(null)
            .addCheckListener(
                AccessibilityValidator.AccessibilityCheckListener { _, results -> results.mapTo(collected) { it.toAtfResult() } },
            )
            .check(rootView)
    } finally {
        Locale.setDefault(priorLocale) // sets the display and format defaults too, so theirs come after it
        for ((category, locale) in priorOf) Locale.setDefault(category, locale)
        if (prior == ROBOLECTRIC_FINGERPRINT) ShadowBuild.setFingerprint(prior)
    }
    return collected
}
