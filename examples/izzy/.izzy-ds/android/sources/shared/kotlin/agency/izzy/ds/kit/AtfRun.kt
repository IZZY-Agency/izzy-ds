package agency.izzy.ds.kit

import android.view.View
import com.google.android.apps.common.testing.accessibility.framework.integrations.espresso.AccessibilityValidator

/**
 * The validator every run of ATF uses, on both engines: checks from the root view, never throws for a result, and hands
 * every result (`ERROR`, `WARNING`, `INFO` and the rest) to [collector] through its listener. [nodes] are the Compose nodes
 * of the view it checks, for the elements' full sizes, [live] its live tree, for their places, and [names] the names of the
 * unit's windows. Without them no size, no place and no name is recorded.
 */
fun izzyValidator(collector: MutableList<AtfResult>, nodes: ComposeNodes? = null, names: ElementNames? = null, live: LiveTree? = null): AccessibilityValidator =
    AccessibilityValidator()
        .setRunChecksFromRootView(true)
        .setThrowExceptionFor(null)
        .addCheckListener(
            AccessibilityValidator.AccessibilityCheckListener { _, results -> results.mapTo(collector) { it.toAtfResult(nodes, names, live) } },
        )

/** The check a window ATF could not read is recorded under, as a `NOT_RUN`; izzy-ds's judge reads it (`rendered.ts`). */
internal const val WINDOW_NOT_READ = "WindowNotRead"

/** What ATF gave over a unit's windows: [completed] when it read every one, and [checksRun] checks (0 when it read none). */
internal class WindowsAtf(val results: List<AtfResult>, val completed: Boolean, val checksRun: Int)

/**
 * Runs ATF ([atf]) over [root], the unit's own window, and then over the others of [windowsNow]. A result says which window its
 * element is in ([AtfResult.elementWindow]), as each window numbers its elements from 0. A window that throws is recorded as a
 * [WINDOW_NOT_READ] with the throwable's text and leaves the run incomplete; what the other windows gave stays.
 * [atf] asks the names of the unit's windows it is handed: their counts are settled when every window has been judged.
 *
 * [windowsNow] reads the windows there are, and is asked again when all are judged: an accessibility callback of a view can
 * open or close one, and a window's number is its place among them. Where they are others by then, no element has a place.
 */
internal fun runAtfInWindows(root: View, windowsNow: () -> List<View>, atf: (View, ElementNames) -> List<AtfResult>): WindowsAtf {
    val windows = windowsNow()
    val names = ElementNames(listOf(root) + windows)
    val results = mutableListOf<AtfResult>()
    val all = listOf(root) + windows.filter { it !== root }
    var read = 0
    all.forEachIndexed { i, window ->
        val name = "window ${i + 1}"
        try {
            results += atf(window, names).map { it.copy(elementWindow = i + 1) }
            read += 1
        } catch (t: Throwable) {
            results += AtfResult(WINDOW_NOT_READ, "NOT_RUN", 0, name, false, false, null, describe(t), elementWindow = i + 1)
        }
    }
    val after = windowsNow()
    val same = after.size == windows.size && after.zip(windows).all { (a, b) -> a === b }
    val settled = names.settled(results).map { if (same || it.elementId == null) it else it.copy(elementPlace = null, elementUnplaced = Unplaced.WINDOWS_CHANGED) }
    // Not even the unit's own window in the list: it can't say which others the picture shows.
    return WindowsAtf(settled, completed = root in windows && read == all.size, checksRun = if (read == 0) 0 else atfChecksRun())
}
