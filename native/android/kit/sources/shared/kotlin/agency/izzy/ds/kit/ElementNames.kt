package agency.izzy.ds.kit

import android.content.res.Resources
import android.view.View
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import com.google.android.apps.common.testing.accessibility.framework.uielement.ViewHierarchyElement

/** The [name] an element has of its own, and how many elements of the unit's windows have it ([count]). */
data class ElementName(val name: String, val count: Int)

/**
 * The names a spec's exception may call the elements of [windows] by (issue #173): a Compose node's test tag, or the
 * resource name of a View's id. An element's place in its window ([elementId]) is another element's once the layout
 * changes; a name is an element's own, but only when it is the only one with it, so each name comes with its count.
 *
 * Make one of these for a unit, with every window it shows, and ask it on the main thread in the same call that judges the
 * elements: the count is read once, when the first name is asked for. It is taken from the views and from Compose's own nodes,
 * the ones that are off the screen too, and not from what a judge saw of them: ATF asks a node for its tag in an extra
 * request, and goes on without the tag when that fails. A name that only the judge has, such as one a custom view gives
 * the parts it draws, has the count 0. izzy-ds takes a name with the count 1 only (`src/adapters/android/exception-rules.ts`).
 */
class ElementNames(windows: List<View>) {
    private val counts: Map<String, Int> by lazy(LazyThreadSafetyMode.NONE) {
        windows.distinct().flatMap { viewsOf(it) }.flatMap { view ->
            val tags = (view as? ViewRootForTest)?.let { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }.orEmpty().mapNotNull(::testTag)
            tags + listOfNotNull(resourceName(view))
        }.groupingBy { it }.eachCount()
    }

    /** The name of a Compose node, or `null` when it has no test tag. */
    fun of(node: SemanticsNode): ElementName? = testTag(node)?.let(::counted)

    /**
     * The name of ATF's element: its test tag, which ATF reads whether or not `testTagsAsResourceId` is on, else its resource
     * name, which is a View's id, or the tag where that switch is on. `null` when it has neither.
     */
    fun of(element: ViewHierarchyElement): ElementName? {
        // Typed explicitly, as in [toAtfResult]: the getters carry an annotation that is not on an app's classpath.
        val tag: CharSequence? = element.testTag
        val resource: String? = element.resourceName
        return (tag?.toString() ?: resource)?.let(::counted)
    }

    private fun counted(name: String) = ElementName(name, counts[name] ?: 0)

    private fun testTag(node: SemanticsNode): String? = node.config.getOrNull(SemanticsProperties.TestTag)

    /** As the platform names a view to accessibility: nothing for an id that is no resource, such as a generated one. */
    private fun resourceName(view: View): String? = try {
        if (view.id == View.NO_ID) null else view.resources?.getResourceName(view.id)
    } catch (_: Resources.NotFoundException) {
        null
    }
}
