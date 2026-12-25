package agency.izzy.ds.kit

import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import com.google.android.apps.common.testing.accessibility.framework.uielement.AccessibilityHierarchyAndroid
import com.google.android.apps.common.testing.accessibility.framework.uielement.ViewHierarchyElement
import com.google.android.apps.common.testing.accessibility.framework.uielement.WindowHierarchyElement
import java.util.IdentityHashMap

/**
 * Why an element has no place among those of its name: [VIRTUAL], a part a view draws itself; [TREE_CHANGED] and [TREE_UNREAD],
 * its window's tree gave another answer, or none, when it was read again ([LiveTree]); [WINDOWS_CHANGED], a window opened or
 * closed while the unit was judged ([runAtfInWindows]). All but the first are so for every element of the window, or of the unit.
 */
object Unplaced {
    const val VIRTUAL = "virtual"
    const val TREE_CHANGED = "tree-changed"
    const val TREE_UNREAD = "tree-unread"
    const val WINDOWS_CHANGED = "windows-changed"
}

/**
 * Which of the elements of its window with one resource name an element is, from 1 ([place]), or why that is not known
 * ([unplaced], one of [Unplaced]).
 */
data class ElementPlace(val place: Int?, val unplaced: String?)

/** One thing of the live trees that has a name: a View's resource name or a Compose node's test tag, the [place]th with it. */
class Named(val name: String, val place: Int)

/** What ATF's element is in the live trees: [named] when it is one that has a name, or [unknown], why that can't be told. */
class LiveMatch(val named: Named?, val unknown: String? = null)

/**
 * The live tree of the window that [view] is in: what has a name in it, in its own order, on the screen or off it, and which of it an
 * element of ATF's is (issue #214).
 *
 * The match is exact, not by looks. ATF makes each element from an accessibility node, and two of those are equal exactly when
 * the view, the virtual id within it and the window are (`AccessibilityNodeInfo.equals`); Compose gives a node its semantics
 * node's id as the virtual id. A View's element ATF ties to the View itself. A part that a view draws and describes to
 * accessibility itself matches neither.
 *
 * ATF's validator keeps those nodes to itself, so the hierarchy is built once more with ATF's own builder, which hands them
 * out, and with the builder's defaults, as the validator does: what it asks a node for beside its properties refreshes that
 * node, and only then are the children that are not important for accessibility among its own. Make one of these for each run
 * over a window and ask it from the validator's listener: that is the same call on the main thread as the run, so no frame,
 * layout or recomposition comes between the two. A view that answers differently the second time still can, or one that fails:
 * the two are compared in every field that tells one element from another ([Again.isLike]), and where they differ, or the
 * second can't be built, no element of the window is known. What ATF found on it stays.
 */
class LiveTree(view: View) {
    // the validator goes up to it as well (setRunChecksFromRootView): a preview's own view is below it
    private val root: View = view.rootView

    private val byNode = HashMap<AccessibilityNodeInfo, Named>()
    private val byView = IdentityHashMap<View, Named>()

    // how many things of the live tree have each name
    private val holders = HashMap<String, Int>()

    // whether every node with a name has an identity of its own, as its composition's ids give it; else none is known by it
    private var distinct = true

    /** How many times all of a window was gone through, live or as ATF has it: as often for one element as for thousands. */
    internal var passes = 0
        private set

    init {
        passes += 1
        // in the tree's order: a composition's nodes, then the views it holds
        for (v in viewsOf(root)) {
            resourceNameOf(v)?.let { byView[v] = next(it) }
            for (node in (v as? ViewRootForTest)?.let { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }.orEmpty()) {
                val tag = testTagOf(node) ?: continue
                if (byNode.put(AccessibilityNodeInfo(v, node.id), next(tag)) != null) distinct = false
            }
        }
    }

    private fun next(name: String) = Named(name, (holders[name] ?: 0) + 1).also { holders[name] = it.place }

    /** The window as ATF judged it, beside the hierarchy built again: asked once, as every element of a run is of one window. */
    private inner class Judged(window: WindowHierarchyElement) {
        val again: Again?
        val unknown: String?
        val audited: Map<String, Int> // how many of ATF's elements have each resource name

        init {
            passes += 1
            again = try { Again(root) } catch (_: Throwable) { null } // a view's own code runs there, and can fail
            val elements = window.allViews
            unknown = if (again == null) Unplaced.TREE_UNREAD else if (distinct && again.isLike(elements)) null else Unplaced.TREE_CHANGED
            audited = elements.mapNotNull(::resourceOf).groupingBy { it }.eachCount()
        }
    }

    private var judged: Judged? = null

    private fun judged(e: ViewHierarchyElement): Judged = judged ?: Judged(e.window).also { judged = it }

    /** What ATF's element [e] of this window is. */
    fun match(e: ViewHierarchyElement): LiveMatch {
        val window = judged(e)
        if (window.unknown != null || window.again == null) return LiveMatch(null, window.unknown)
        val id = e.condensedUniqueId
        return LiveMatch(window.again.views[id]?.let(byView::get) ?: window.again.nodes[id]?.let(byNode::get))
    }

    /**
     * For an element that has a resource name, by which [elementId] prints it, which of the elements of its window with that
     * name it is, in the order of the live tree: all of them, whether ATF has them or not, so that the number izzy-ds prints
     * beside a shared name stays with its element when another one stops failing or leaves the screen. An element that is none
     * of the live tree's has a place only when it is the only one with the name. `null` without a resource name: such an
     * element is printed by its class and ATF's own number, which is its own. In a tree that can't be told no element has a place.
     */
    fun placeOf(e: ViewHierarchyElement): ElementPlace? {
        val match = match(e)
        if (match.unknown != null) return ElementPlace(null, match.unknown)
        val resource = resourceOf(e) ?: return null
        val named = match.named
        if (named != null && named.name == resource) return ElementPlace(named.place, null)
        val alone = resource !in holders && judged(e).audited[resource] == 1
        return if (alone) ElementPlace(1, null) else ElementPlace(null, Unplaced.VIRTUAL)
    }

    /**
     * ATF's builder takes its maps as Guava's `BiMap`, which is on an app's classpath at run time only: they are made and
     * handed over by reflection, and read as the `Map`s they are.
     */
    @Suppress("UNCHECKED_CAST")
    private class Again(root: View) {
        private val biMap = Class.forName("com.google.common.collect.BiMap")
        private val create = Class.forName("com.google.common.collect.HashBiMap").getMethod("create")
        val nodes = create.invoke(null) as Map<Long, AccessibilityNodeInfo>
        val views = create.invoke(null) as Map<Long, View>
        private val elements: List<ViewHierarchyElement>

        init {
            val builder = AccessibilityHierarchyAndroid.newBuilder(root)
            builder.javaClass.getMethod("setNodeInfoOriginMap", biMap).invoke(builder, nodes)
            builder.javaClass.getMethod("setViewOriginMap", biMap).invoke(builder, views)
            elements = builder.build().activeWindow.allViews.toList()
        }

        /**
         * Whether [judged] are the same elements in the same places of the tree, by all that tells one from another: a number
         * of one is then the other's. Two that are equal in all of it nobody can tell apart, ATF itself included.
         */
        fun isLike(judged: Collection<ViewHierarchyElement>): Boolean =
            judged.size == elements.size && judged.zip(elements).all { (a, b) -> shape(a) == shape(b) }

        // Typed explicitly, as in [toAtfResult]: the getters carry an annotation that is not on an app's classpath.
        private fun shape(e: ViewHierarchyElement): List<Any?> {
            val parent: ViewHierarchyElement? = e.parentView
            val className: CharSequence? = e.className
            val role: CharSequence? = e.accessibilityClassName
            val resource: String? = e.resourceName
            val tag: CharSequence? = e.testTag
            val text: CharSequence? = e.text
            val description: CharSequence? = e.contentDescription
            val state: CharSequence? = e.stateDescription
            val hint: CharSequence? = e.hintText
            val b = e.boundsInScreen
            return listOf(e.id, parent?.id, resource, b.left, b.top, b.right, b.bottom, e.isEnabled, e.isClickable, e.isLongClickable) +
                listOf(className, role, tag, text, description, state, hint).map { it?.toString() }
        }
    }
}
