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
 * Why nobody can tell which element it is: [VIRTUAL], a part a view draws itself, beside another element of its name;
 * [ELEMENT_CHANGED], it described itself differently when its window's tree was read again ([LiveTree]); [TREE_CHANGED] and
 * [TREE_UNREAD], that tree had other elements then, or could not be read; [WINDOWS_CHANGED], a window opened or closed while the
 * unit was judged ([runAtfInWindows]). The last three are so for every element of the window, or of the unit.
 */
object Unplaced {
    const val VIRTUAL = "virtual"
    const val ELEMENT_CHANGED = "element-changed"
    const val TREE_CHANGED = "tree-changed"
    const val TREE_UNREAD = "tree-unread"
    const val WINDOWS_CHANGED = "windows-changed"
}

/**
 * Which of the elements of its window with one name an element is, from 1 ([place]), or why that is not known
 * ([unplaced], one of [Unplaced]).
 */
data class ElementPlace(val place: Int?, val unplaced: String?)

/** One thing of the live trees that has a name: a View's resource name or a Compose node's test tag, the [place]th with it. */
class Named(val name: String, val place: Int)

/**
 * What ATF's element is in the live trees: [named] when it is one that has a name, which is a test tag when it is a Compose
 * [node], or [unknown], why that can't be told.
 */
class LiveMatch(val named: Named?, val unknown: String? = null, val node: Boolean = false)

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
 * layout or recomposition comes between the two. A view that answers differently the second time still can, or one that fails.
 * Where the two have not the same elements below the same parents ([Again.hasShapeOf]), or the second can't be built, no element of
 * the window is known. Where they have, an element is known when it is the same in every field that tells one from another
 * ([Again.isAlike]): a clock does not take the place of the button beside it. What ATF found stays.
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

    init {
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
        val audited: Map<String, Int> // how many of ATF's elements go by each name

        init {
            again = try { Again(root) } catch (_: Throwable) { null } // a view's own code runs there, and can fail
            val elements = window.allViews
            unknown = if (again == null) Unplaced.TREE_UNREAD else if (distinct && again.hasShapeOf(elements)) null else Unplaced.TREE_CHANGED
            audited = elements.mapNotNull { namesOf(it).firstOrNull() }.groupingBy { it }.eachCount()
        }
    }

    private var judged: Judged? = null

    private fun judged(e: ViewHierarchyElement): Judged = judged ?: Judged(e.window).also { judged = it }

    /** What ATF's element [e] of this window is. */
    fun match(e: ViewHierarchyElement): LiveMatch {
        val window = judged(e)
        if (window.unknown != null || window.again == null) return LiveMatch(null, window.unknown)
        if (!window.again.isAlike(e)) return LiveMatch(null, Unplaced.ELEMENT_CHANGED)
        val id = e.condensedUniqueId
        window.again.views[id]?.let(byView::get)?.let { return LiveMatch(it) }
        return LiveMatch(window.again.nodes[id]?.let(byNode::get), node = true)
    }

    /**
     * The name of ATF's element [e], by which [elementId] prints it, a spec's exception may call it and [placeOf] counts it: the
     * test tag of the live Compose node it is, whether or not `testTagsAsResourceId` makes that its resource name, so that it is the
     * same on both engines (issue #235). For any other, and one that can't be told, what ATF has ([namesOf]). `null` when it has none.
     */
    fun nameOf(e: ViewHierarchyElement): String? = match(e).takeIf { it.node }?.named?.name ?: namesOf(e).firstOrNull()

    /**
     * For an element that has a name ([nameOf]), by which [elementId] prints it, which of the elements of its window with that
     * name it is, in the order of the live tree: all of them, whether ATF has them or not, so that the number izzy-ds prints
     * beside a shared name stays with its element when another one stops failing or leaves the screen. An element that is none
     * of the live tree's has a place only when it is the only one with the name. `null` without a name: such an
     * element is printed by its class and ATF's own number, which is its own. An element that can't be told ([LiveMatch.unknown]) has no
     * place, with a name or without.
     */
    fun placeOf(e: ViewHierarchyElement): ElementPlace? {
        val match = match(e)
        if (match.unknown != null) return ElementPlace(null, match.unknown)
        val name = nameOf(e) ?: return null
        val named = match.named
        if (named != null && named.name == name) return ElementPlace(named.place, null)
        val alone = name !in holders && judged(e).audited[name] == 1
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
        private val byId: Map<Int, ViewHierarchyElement>

        init {
            val builder = AccessibilityHierarchyAndroid.newBuilder(root)
            builder.javaClass.getMethod("setNodeInfoOriginMap", biMap).invoke(builder, nodes)
            builder.javaClass.getMethod("setViewOriginMap", biMap).invoke(builder, views)
            elements = builder.build().activeWindow.allViews.toList()
            byId = elements.associateBy { it.id }
        }

        /** Whether [judged] are as many elements, each below the same parent: a number is then of one place in both trees. */
        fun hasShapeOf(judged: Collection<ViewHierarchyElement>): Boolean =
            judged.size == elements.size && judged.zip(elements).all { (a, b) -> a.id == b.id && parentOf(a) == parentOf(b) }

        /**
         * Whether [judged], of a tree of the same shape, is the element here at its place, by all that tells one from another. Two
         * that are equal in all of it, ATF's tag included, are told apart by that place alone: the order they were read in.
         */
        fun isAlike(judged: ViewHierarchyElement): Boolean = byId[judged.id]?.let { fields(it) == fields(judged) } ?: false

        private fun parentOf(e: ViewHierarchyElement): Int? {
            val parent: ViewHierarchyElement? = e.parentView
            return parent?.id
        }

        // Typed explicitly, as in [toAtfResult]: the getters carry an annotation that is not on an app's classpath.
        private fun fields(e: ViewHierarchyElement): List<Any?> {
            val className: CharSequence? = e.className
            val role: CharSequence? = e.accessibilityClassName
            val resource: String? = e.resourceName
            val tag: CharSequence? = e.testTag
            val text: CharSequence? = e.text
            val description: CharSequence? = e.contentDescription
            val state: CharSequence? = e.stateDescription
            val hint: CharSequence? = e.hintText
            val b = e.boundsInScreen
            return listOf(resource, b.left, b.top, b.right, b.bottom, e.isEnabled, e.isClickable, e.isLongClickable) +
                listOf(className, role, tag, text, description, state, hint).map { it?.toString() }
        }
    }
}
