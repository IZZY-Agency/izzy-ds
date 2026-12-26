package agency.izzy.ds.kit

import com.google.android.apps.common.testing.accessibility.framework.AccessibilityCheckPreset
import com.google.android.apps.common.testing.accessibility.framework.AccessibilityViewCheckResult
import com.google.android.apps.common.testing.accessibility.framework.uielement.ViewHierarchyElement
import java.util.Locale

/**
 * One result of Google's Accessibility Test Framework (ATF), as izzy-ds records it on the JVM and on the emulator:
 * [check] is the check's class name (`TouchTargetSizeCheck`), [type] the result type (`ERROR`, `WARNING`, `INFO`,
 * `NOT_RUN`, `SUPPRESSED`), [id] the result id ATF gives the result within its check (`getResultId()`, the
 * `RESULT_ID_…` constants), [element] the element's [elementId], [elementOrAncestorNotEnabled] whether that element or
 * an ancestor of it in ATF's hierarchy is not enabled ([notEnabledInHierarchy]), [elementAgainstScrollableEdge] ATF's own
 * `isAgainstScrollableEdge` of the element (a scrollable container's edge may cut it), [elementFullSize] the element's
 * uncut size when exactly one Compose node matches it ([ComposeNodes.fullSize]), [message] ATF's English message, and
 * [elementName] the name of the element's own and how many elements have it ([ElementNames]), `null` when it has none, and
 * [elementKind] what [element] is, one of [ElementKind],
 * [elementWindow] the unit's window it is in, from 1, [elementPlace] which of the elements of that window with its
 * name it is and [elementUnplaced] why that is not known ([ElementPlace]; both `null` for one printed by its class, whose
 * number is its own, in a tree that can be told). [elementId] is ATF's number of the element within its window, `null` where
 * there is none: izzy-ds prints it for an element that has no place, and knows no element by it. An element is told apart by
 * these, not by what [element] looks like: a tag can hold any text (issue #214). [elementText] is
 * the element's text on a result of the text contrast check alone, `null` when it has none: izzy-ds looks for it among the
 * texts the kit measured ([TextContrast.elements]). [elementTextCount] is how many elements of the windows ATF judged say
 * that text, counted when it has judged them all ([ElementNames.settled]); `null` when it could not read every window.
 * [elementTextDigest] tells the texts apart that are written cut ([digestOfCut]).
 * The id is what tells a `NOT_RUN` that only says "does not apply to this element" from one that says "could not be
 * done"; izzy-ds's judge reads it (`src/adapters/android/atf-not-run.ts`), and reads [elementOrAncestorNotEnabled] to
 * leave text contrast unjudged on an inactive control, and [elementAgainstScrollableEdge] with [elementFullSize] to judge a
 * target, and to leave a text's contrast unjudged, where a scrollable edge cuts it. The result itself is recorded as ATF
 * gave it.
 */
data class AtfResult(
    val check: String,
    val type: String,
    val id: Int,
    val element: String,
    val elementOrAncestorNotEnabled: Boolean,
    val elementAgainstScrollableEdge: Boolean,
    val elementFullSize: FullSize?,
    val message: String,
    val elementName: ElementName? = null,
    val elementPlace: Int? = null,
    val elementText: String? = null,
    val elementTextCount: Int? = null,
    val elementTextDigest: String? = null,
    val elementWindow: Int = 1,
    val elementUnplaced: String? = null,
    val elementId: Int? = null,
    val elementKind: String = ElementKind.NONE,
)

/**
 * What a result's [AtfResult.element] is: [NAME], the element's test tag or resource name, which an app gave; [CLASS], the class
 * and number izzy-ds writes for an element without either; [NONE], no element. izzy-ds asks this and never the
 * text, as a name can look like the other two.
 */
object ElementKind {
    const val NAME = "name"
    const val CLASS = "class"
    const val NONE = "none"
}

/**
 * The element's [name] when it has one ([LiveTree.nameOf]), else `class:<className>#<index>`. [index] is ATF's id of the
 * element within its window ([ViewHierarchyElement.getId]), so two unnamed elements of one class stay apart.
 */
fun elementId(e: ViewHierarchyElement, name: String?, index: Int): String = name ?: "class:${e.className}#$index"

/**
 * The ATF checks a run over a screen evaluates, by class name, sorted: those of the LATEST preset, which
 * `AccessibilityValidator()` uses on both engines (13 in ATF 4.1.1). Called by reflection: the method returns a Guava set,
 * and ATF gives Guava at run time only, so on an app's instrumented-test classpath its type can't be named.
 */
fun atfChecks(): List<String> = AccessibilityCheckPreset::class.java
    .getMethod("getAccessibilityHierarchyChecksForPreset", AccessibilityCheckPreset::class.java)
    .invoke(null, AccessibilityCheckPreset.LATEST).let { set -> (set as Collection<*>).map { it!!.javaClass.simpleName }.sorted() }

/** How many they are: a result's `a11yChecksRun`. */
fun atfChecksRun(): Int = atfChecks().size

/**
 * Whether [e] or an ancestor of it is not enabled in ATF's hierarchy. Compose puts "not enabled" on a control's node and
 * leaves the text inside it enabled: a disabled or loading Button's label is an enabled `TextView` whose parent is the
 * not-enabled clickable node (Plan 6 Task 22's probe). ATF's own rule for a not-enabled view (`TextContrastCheck` 13)
 * therefore never fires on Compose text; this is the fact the judge needs to apply it. An element-less result is `false`.
 */
fun notEnabledInHierarchy(e: ViewHierarchyElement?): Boolean =
    generateSequence(e) { it.parentView }.any { !it.isEnabled }

/**
 * This result as an [AtfResult], with its element's full size from [nodes] and its name and place from [names] and [live]; a result ATF ties to no element (a check that
 * did not run) names `none`.
 */
fun AccessibilityViewCheckResult.toAtfResult(nodes: ComposeNodes?, names: ElementNames?, live: LiveTree?): AtfResult {
    // Typed explicitly: ATF annotates the getter with checker-qual's @Nullable, which is not on an app's classpath.
    val e: ViewHierarchyElement? = element
    val check: String = accessibilityHierarchyCheck.simpleName
    val name = if (e == null) null else if (live == null) namesOf(e).firstOrNull() else live.nameOf(e)
    val place = if (e == null || live == null) null else live.placeOf(e)
    val text: CharSequence? = if (check == "TextContrastCheck") e?.text else null
    return AtfResult(
        check = check,
        type = type.name,
        id = resultId,
        element = if (e == null) "none" else elementId(e, name, e.id),
        elementOrAncestorNotEnabled = notEnabledInHierarchy(e),
        elementAgainstScrollableEdge = e?.isAgainstScrollableEdge ?: false,
        elementFullSize = if (e == null) null else nodes?.fullSize(e),
        message = getMessage(Locale.ENGLISH).toString(),
        elementName = if (e == null || live == null) null else names?.of(e, live),
        elementPlace = place?.place,
        elementUnplaced = place?.unplaced,
        elementId = e?.id,
        elementKind = if (e == null) ElementKind.NONE else if (name != null) ElementKind.NAME else ElementKind.CLASS,
        elementText = text?.toString()?.takeIf { it.isNotBlank() }?.let(::cutText),
        elementTextDigest = text?.toString()?.let(::digestOfCut),
    )
}
