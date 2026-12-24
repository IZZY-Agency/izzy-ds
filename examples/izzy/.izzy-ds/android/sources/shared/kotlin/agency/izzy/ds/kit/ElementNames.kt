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
 * elements: the live trees are read once, when the first name is asked for. The count is the larger of two, so that neither
 * can hide an element the other one has: of the views and Compose's own nodes, the ones that are off the screen too (ATF asks
 * a node for its tag in an extra request, and goes on without the tag when that fails), and of the elements ATF audited (a
 * custom view's own tree of the parts it draws is in no view). The second is whole only when every window was judged
 * ([settled]). izzy-ds takes a name with the count 1 only (`src/adapters/android/exception-rules.ts`).
 */
class ElementNames(windows: List<View>) {
    private val counts: Map<String, Int> by lazy(LazyThreadSafetyMode.NONE) {
        windows.distinct().flatMap { viewsOf(it) }.flatMap { view ->
            val tags = (view as? ViewRootForTest)?.let { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }.orEmpty().mapNotNull(::testTag)
            tags + listOfNotNull(resourceName(view))
        }.groupingBy { it }.eachCount()
    }

    // how many texts of the live trees go by each name
    private val texts: Map<String, Int> by lazy(LazyThreadSafetyMode.NONE) {
        windows.distinct().flatMap { viewsOf(it) }.flatMap { view ->
            val composed = (view as? ViewRootForTest)?.let { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }.orEmpty()
                .filter { !layoutOf(it)?.layoutInput?.text?.text.isNullOrBlank() }.mapNotNull(::textTag)
            composed + listOfNotNull((view as? TextView)?.takeIf { !it.text.isNullOrBlank() }?.let(::resourceName))
        }.groupingBy { it }.eachCount()
    }

    // every window ATF judged, as it built it
    private val audited = IdentityHashMap<WindowHierarchyElement, Boolean>()

    /** The name of a Compose node, or `null` when it has no test tag. */
    fun of(node: SemanticsNode): ElementName? = testTag(node)?.let(::counted)

    /**
     * The name the text that [node] lays out goes by (issue #167): its own test tag, else that of the nearest element that
     * merges what is within it, as accessibility presents the two as one, so a Button's tag names its label. Never that of
     * any other element around it: a tag on the whole screen, or on one that only clears the semantics, would let one
     * exception cover every text there. `null` when that element has no tag.
     */
    fun ofText(node: SemanticsNode): TextName? = textTag(node)?.let(::textName)

    /** The name of a View's text: the resource name of its id. */
    fun ofText(view: TextView): TextName? = resourceName(view)?.let(::textName)

    /**
     * The name of a text that the semantics hide, where [node] is what hides it: the tag of the nearest element that merges,
     * from [node] itself on. A tag beside `clearAndSetSemantics` is no name of a text: nothing says which text it would be. No tree holds such a text, so [TextName.texts] is without it: whoever finds them drawn adds them.
     */
    fun ofHiddenText(node: SemanticsNode): TextName? = tagOfWhole(node)?.let(::textName)

    /**
     * The name of ATF's element: its test tag, which ATF reads whether or not `testTagsAsResourceId` is on, else its resource
     * name, which is a View's id, or the tag where that switch is on. `null` when it has neither.
     */
    fun of(element: ViewHierarchyElement): ElementName? {
        audited[element.window] = true
        return namesOf(element).firstOrNull()?.let(::counted)
    }

    /**
     * [results] once every window was judged: each name's count is raised to the number of audited elements that have it, and
     * each text gets the number of audited elements that say it. A window that could not be read may say it too, and then no
     * number is known.
     */
    fun settled(results: List<AtfResult>): List<AtfResult> {
        val saying = if (results.any { it.check == WINDOW_NOT_READ }) null else audited.keys.flatMap { it.allViews }.mapNotNull { e ->
            val text: CharSequence? = e.text
            text?.let { sameWords(cutText(it.toString())) }
        }.groupingBy { it }.eachCount()
        val seen = audited.keys.flatMap { it.allViews }.flatMap { namesOf(it).distinct().map(::cut) }.groupingBy { it }.eachCount()
        return results.map { r ->
            r.copy(
                elementName = r.elementName?.let { it.copy(count = maxOf(it.count, seen[it.name] ?: 0)) },
                elementTextCount = r.elementText?.let { saying?.get(sameWords(it)) },
            )
        }
    }

    /** A text as izzy-ds compares two (`asCompared` in `text-contrast.ts`): a line break or a run of spaces is one space, and there is none around it. */
    private fun sameWords(text: String) = text.map { if (it.isWhitespace() || it == '\uFEFF') ' ' else it }.joinToString("").split(' ').filter(String::isNotEmpty).joinToString(" ")

    /** ATF's element's test tag, then its resource name, those it has. */
    private fun namesOf(element: ViewHierarchyElement): List<String> {
        // Typed explicitly, as in [toAtfResult]: the getters carry an annotation that is not on an app's classpath.
        val tag: CharSequence? = element.testTag
        val resource: String? = element.resourceName
        return listOfNotNull(tag?.toString(), resource)
    }

    private fun textName(name: String) = TextName(cut(name), counts[name] ?: 0, texts[name] ?: 0)

    private fun textTag(node: SemanticsNode): String? = testTag(node) ?: tagOfWhole(node)

    /** The tag of the nearest element, [node] or one around it, that merges what is within it. */
    private fun tagOfWhole(node: SemanticsNode): String? = generateSequence(node) { it.parent }.firstOrNull { it.config.isMergingSemanticsOfDescendants }?.let(::testTag)

    private fun counted(name: String) = ElementName(cut(name), counts[name] ?: 0)

    private fun cut(name: String) = name.take(MAX_ELEMENT_NAME + 1)

    private fun testTag(node: SemanticsNode): String? = node.config.getOrNull(SemanticsProperties.TestTag)

    /** As the platform names a view to accessibility: nothing for an id that is no resource, such as a generated one. */
    private fun resourceName(view: View): String? = try {
        if (view.id == View.NO_ID) null else view.resources?.getResourceName(view.id)
    } catch (_: Resources.NotFoundException) {
        null
    }
}
