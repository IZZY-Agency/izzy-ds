package agency.izzy.ds.kit

import com.google.android.apps.common.testing.accessibility.framework.AccessibilityViewCheckResult
import com.google.android.apps.common.testing.accessibility.framework.uielement.ViewHierarchyElement
import java.util.Locale

/**
 * One result of Google's Accessibility Test Framework (ATF), as izzy-ds records it on the JVM and on the emulator:
 * [check] is the check's class name (`TouchTargetSizeCheck`), [type] the result type (`ERROR`, `WARNING`, `INFO`,
 * `NOT_RUN`, `SUPPRESSED`), [element] the element's [elementId], and [message] ATF's English message.
 */
data class AtfResult(val check: String, val type: String, val element: String, val message: String)

/**
 * The element's resource name when it has one, else `class:<className>#<index>`. [index] is ATF's id of the element
 * within its window ([ViewHierarchyElement.getId]), so two unnamed elements of one class stay apart.
 */
fun elementId(e: ViewHierarchyElement, index: Int): String = e.resourceName ?: "class:${e.className}#$index"

/** This result as an [AtfResult]; a result ATF ties to no element (a check that did not run) names `none`. */
fun AccessibilityViewCheckResult.toAtfResult(): AtfResult {
    // Typed explicitly: ATF annotates the getter with checker-qual's @Nullable, which is not on an app's classpath.
    val e: ViewHierarchyElement? = element
    return AtfResult(
        check = accessibilityHierarchyCheck.simpleName,
        type = type.name,
        element = if (e == null) "none" else elementId(e, e.id),
        message = getMessage(Locale.ENGLISH).toString(),
    )
}
