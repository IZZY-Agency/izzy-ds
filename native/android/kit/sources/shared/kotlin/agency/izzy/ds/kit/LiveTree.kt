package agency.izzy.ds.kit

import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import com.google.android.apps.common.testing.accessibility.framework.uielement.AccessibilityHierarchyAndroid
import com.google.android.apps.common.testing.accessibility.framework.uielement.ViewHierarchyElement
import java.util.IdentityHashMap

/** Why an element has no place among those of its name: [VIRTUAL], a part a view draws itself, or [TREE_CHANGED] ([LiveTree]). */
object Unplaced {
    const val VIRTUAL = "virtual"
    const val TREE_CHANGED = "tree-changed"
}

/**
 * Which of the elements of its window with one resource name an element is, from 1 ([place]), or why that is not known
 * ([unplaced], one of [Unplaced]).
 */
data class ElementPlace(val place: Int?, val unplaced: String?)

/** One thing of the live trees that has a name: a View's resource name or a Compose node's test tag. */
class Named(val name: String)

/** What ATF's element is in the live trees: [known] when that can be told, and then [named] when it is one that has a name. */
class LiveMatch(val known: Boolean, val named: Named?)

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
 * node, and only then are the children that are not important for accessibility among its own. Make one of these for each run over a window and ask it from the validator's listener:
 * that is the same call on the main thread as the run, so no frame, layout or recomposition comes between the two. A view that
 * answers differently the second time still can, so the two are compared, and where they differ no element is known.
 */
class LiveTree(view: View) {
    // the validator goes up to it as well (setRunChecksFromRootView): a preview's own view is below it
    private val root: View = view.rootView

    private val byNode = HashMap<AccessibilityNodeInfo, Named>()
    private val byView = IdentityHashMap<View, Named>()

    // whether every node with a name has an identity of its own, as its composition's ids give it; else none is known by it
    private var distinct = true

    /** Everything that has a name, in the tree's order: a composition's nodes, then the views it holds. */
    val named: List<Named>

    init {
        named = viewsOf(root).flatMap { view ->
            val own = resourceNameOf(view)?.let { name -> Named(name).also { byView[view] = it } }
            val nodes = (view as? ViewRootForTest)?.let { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }.orEmpty()
            listOfNotNull(own) + nodes.mapNotNull { node -> nameNode(view, node) }
        }.toList()
    }

    private fun nameNode(view: View, node: SemanticsNode): Named? =
        testTagOf(node)?.let { tag -> Named(tag).also { if (byNode.put(AccessibilityNodeInfo(view, node.id), it) != null) distinct = false } }

    // the hierarchy again, with what each of its elements was made from, by the element's id
    private val again: Again by lazy(LazyThreadSafetyMode.NONE) { Again(root) }

    // whether the window ATF judged is the one built again: asked once, as every element of a run is of one window
    private var same: Boolean? = null

    /** What ATF's element [e] of this window is. */
    fun match(e: ViewHierarchyElement): LiveMatch {
        val known = same ?: (distinct && again.isLike(e.window.allViews)).also { same = it }
        if (!known) return LiveMatch(false, null)
        return LiveMatch(true, again.views[e.condensedUniqueId]?.let(byView::get) ?: again.nodes[e.condensedUniqueId]?.let(byNode::get))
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
        if (!match.known) return ElementPlace(null, Unplaced.TREE_CHANGED)
        val resource: String = e.resourceName ?: return null
        val holders = named.filter { it.name == resource }
        val at = holders.indexOfFirst { it === match.named }
        if (at >= 0) return ElementPlace(at + 1, null)
        val alone = holders.isEmpty() && e.window.allViews.count { it.resourceName == resource } == 1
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

        /** Whether [judged] are the same elements in the same places of the tree: a number of one is then the other's. */
        fun isLike(judged: Collection<ViewHierarchyElement>): Boolean =
            judged.size == elements.size && judged.zip(elements).all { (a, b) -> shape(a) == shape(b) }

        private fun shape(e: ViewHierarchyElement): List<Any?> {
            val parent: ViewHierarchyElement? = e.parentView
            val className: CharSequence? = e.className
            val resource: String? = e.resourceName
            val b = e.boundsInScreen
            return listOf(e.id, parent?.id, className?.toString(), resource, b.left, b.top, b.right, b.bottom)
        }
    }
}
