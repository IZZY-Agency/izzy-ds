package agency.izzy.ds.kit

import android.content.res.Resources
import android.view.View
import android.widget.TextView
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.text.TextLayoutResult
import com.google.android.apps.common.testing.accessibility.framework.uielement.ViewHierarchyElement
import com.google.android.apps.common.testing.accessibility.framework.uielement.WindowHierarchyElement
import java.util.IdentityHashMap

/** The [name] an element has of its own, and how many elements of the unit's windows have it ([count]). */
data class ElementName(val name: String, val count: Int)

/** The [name] a text goes by, how many elements have it ([count]) and how many texts it leads to ([texts]). */
data class TextName(val name: String, val count: Int, val texts: Int)

/** The text a Compose node lays out itself, or `null` when it lays out none or hides it from the semantics. */
internal fun layoutOf(node: SemanticsNode): TextLayoutResult? {
    val out = mutableListOf<TextLayoutResult>()
    return out.takeIf { node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(it) == true }?.firstOrNull()
}

/** The longest name an exception can use (`MAX_ELEMENT_NAME` in `exception-rules.ts`); a longer one is written cut to one more. */
const val MAX_ELEMENT_NAME = 200

/**
 * The names a spec's exception may call the elements of [windows] by (issue #173): a Compose node's test tag, or the
 * resource name of a View's id. An element's place in its window ([elementId]) is another element's once the layout
 * changes; a name is an element's own, but only when it is the only one with it, so each name comes with its count.
 *
 * Make one of these for a unit, with every window it shows, and ask it on the main thread in the same call that judges the
 * elements: the live trees are read once, when the first name is asked for. The count is of the views and Compose's own nodes,
 * the ones that are off the screen too (ATF asks a node for its tag in an extra request, and goes on without the tag when that
 * fails), and beside them of the elements ATF audited that are none of those ([LiveTree.match]): a custom view's own tree of
 * the parts it draws is in no view. The second is whole only when every window was judged ([settled]). izzy-ds takes a name
 * with the count 1 only (`src/adapters/android/exception-rules.ts`).
 */
class ElementNames(windows: List<View>) {
    // from the top of each window, as ATF reads it ([LiveTree])
    private val roots: List<View> = windows.map { it.rootView }.distinct()

    private val counts: Map<String, Int> by lazy(LazyThreadSafetyMode.NONE) {
        roots.flatMap { viewsOf(it) }.flatMap { view ->
            val tags = (view as? ViewRootForTest)?.let { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }.orEmpty().mapNotNull(::testTagOf)
            tags + listOfNotNull(resourceNameOf(view))
        }.groupingBy { it }.eachCount()
    }

    // how many texts of the live trees go by each name
    private val texts: Map<String, Int> by lazy(LazyThreadSafetyMode.NONE) {
        roots.flatMap { viewsOf(it) }.flatMap { view ->
            val composed = (view as? ViewRootForTest)?.let { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }.orEmpty()
                .filter { !layoutOf(it)?.layoutInput?.text?.text.isNullOrBlank() }.mapNotNull(::textTag)
            composed + listOfNotNull((view as? TextView)?.takeIf { !it.text.isNullOrBlank() }?.let(::resourceNameOf))
        }.groupingBy { it }.eachCount()
    }

    // every window ATF judged, as it built it, with the live tree it was built from
    private val audited = IdentityHashMap<WindowHierarchyElement, LiveTree>()

    /** The name of a Compose node, or `null` when it has no test tag. */
    fun of(node: SemanticsNode): ElementName? = testTagOf(node)?.let(::counted)

    /**
     * The name the text that [node] lays out goes by (issue #167): its own test tag, else that of the nearest element that
     * merges what is within it, as accessibility presents the two as one, so a Button's tag names its label. Never that of
     * any other element around it: a tag on the whole screen, or on one that only clears the semantics, would let one
     * exception cover every text there. `null` when that element has no tag.
     */
    fun ofText(node: SemanticsNode): TextName? = textTag(node)?.let(::textName)

    /** The name of a View's text: the resource name of its id. */
    fun ofText(view: TextView): TextName? = resourceNameOf(view)?.let(::textName)

    /**
     * The name of a text that the semantics hide, where [node] is what hides it: the tag of the nearest element that merges,
     * from [node] itself on. A tag beside `clearAndSetSemantics` is no name of a text: nothing says which text it would be. No tree holds such a text, so [TextName.texts] is without it: whoever finds them drawn adds them.
     */
    fun ofHiddenText(node: SemanticsNode): TextName? = tagOfWhole(node)?.let(::textName)

    /** The name of ATF's element, by which it is printed too ([LiveTree.nameOf]), or `null` when it has none. [live] is its window's tree. */
    fun of(element: ViewHierarchyElement, live: LiveTree): ElementName? {
        audited[element.window] = live
        return live.nameOf(element)?.let(::counted)
    }

    /**
     * [results] once every window was judged: to each name's count come the audited elements that have it and are not what the
     * live trees have by it, and each text gets the number of audited elements that say it. Nothing shows whether an element that
     * can't be told is one of those: with such, the larger of the two counts is taken. A window that could not be read may say
     * a text too, and then no number is known.
     */
    fun settled(results: List<AtfResult>): List<AtfResult> {
        val saying = if (results.any { it.check == WINDOW_NOT_READ }) null else audited.keys.flatMap { it.allViews }.mapNotNull { e ->
            val text: CharSequence? = e.text
            text?.let { digestOf(it.toString()) }
        }.groupingBy { it }.eachCount()
        val beside = audited.entries.flatMap { (window, live) ->
            window.allViews.flatMap { e -> live.match(e).let { m -> if (m.unknown == null) namesOf(e).distinct().filter { it != m.named?.name }.map(::cut) else emptyList() } }
        }.groupingBy { it }.eachCount()
        // each by its printed name too, which ATF may not have: a name's count has the element itself in it, whatever the live trees hold by now
        val seen = audited.entries.flatMap { (window, live) ->
            window.allViews.flatMap { e -> (namesOf(e) + listOfNotNull(live.nameOf(e))).distinct().map(::cut) }
        }.groupingBy { it }.eachCount()
        return results.map { r ->
            r.copy(
                elementName = r.elementName?.let { it.copy(count = maxOf(it.count + (beside[it.name] ?: 0), seen[it.name] ?: 0)) },
                elementTextCount = r.elementText?.let { saying?.get(r.elementTextDigest ?: digestOf(it)) },
            )
        }
    }

    private fun textName(name: String) = TextName(cut(name), counts[name] ?: 0, texts[name] ?: 0)

    private fun textTag(node: SemanticsNode): String? = testTagOf(node) ?: tagOfWhole(node)

    /** The tag of the nearest element, [node] or one around it, that merges what is within it. */
    private fun tagOfWhole(node: SemanticsNode): String? = generateSequence(node) { it.parent }.firstOrNull { it.config.isMergingSemanticsOfDescendants }?.let(::testTagOf)

    private fun counted(name: String) = ElementName(cut(name), counts[name] ?: 0)

    private fun cut(name: String) = name.take(MAX_ELEMENT_NAME + 1)

}

/** A Compose node's own test tag. An empty one names nothing. */
internal fun testTagOf(node: SemanticsNode): String? = node.config.getOrNull(SemanticsProperties.TestTag)?.ifEmpty { null }

/**
 * What ATF's element itself has to be called by: its test tag, then its resource name, those it has. They are two fields
 * of ATF's: Compose offers a node's tag as extra data, which ATF 4.1.1 asks for whether or not `testTagsAsResourceId` is on, and
 * makes it the resource name as well only where that is on, as in the gallery's screen and not in a preview (issue #235).
 */
internal fun namesOf(element: ViewHierarchyElement): List<String> {
    // Typed explicitly, as in [toAtfResult]: the getters carry an annotation that is not on an app's classpath.
    val tag: CharSequence? = element.testTag
    return listOfNotNull(tag?.toString()?.ifEmpty { null }, resourceOf(element))
}

/** The resource name of ATF's element, where an empty test tag is one too and names nothing. */
internal fun resourceOf(element: ViewHierarchyElement): String? {
    val resource: String? = element.resourceName // typed explicitly, as in [toAtfResult]
    return resource?.ifEmpty { null }
}

/** As the platform names a view to accessibility: nothing for an id that is no resource, such as a generated one. */
internal fun resourceNameOf(view: View): String? = try {
    if (view.id == View.NO_ID) null else view.resources?.getResourceName(view.id)
} catch (_: Resources.NotFoundException) {
    null
}
