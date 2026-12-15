package agency.izzy.ds.rules.psi

import org.jetbrains.kotlin.psi.KtFile

// The detekt 2.0.0-alpha.6 engine (v2) parses with kotlin-compiler 2.4.10, whose IntelliJ PSI keeps its own package,
// com.intellij. rules-core names PSI types only through these aliases, so the same rule source
// compiles against each engine's parser.
typealias PsiElement = com.intellij.psi.PsiElement
typealias PsiErrorElement = com.intellij.psi.PsiErrorElement

/**
 * The first syntax error in document order, or null when the parser read the whole file. The walk follows child,
 * sibling and parent links in a loop and stops at the first error: IntelliJ's `PsiTreeUtil.findChildOfType` recurses
 * on a non-physical file, so a deep expression would overflow the stack.
 */
fun firstErrorElement(file: KtFile): PsiErrorElement? {
    var current: PsiElement? = file.firstChild
    while (current != null) {
        if (current is PsiErrorElement) return current
        val child = current.firstChild
        if (child != null) {
            current = child
            continue
        }
        while (current != null && current != file && current.nextSibling == null) current = current.parent
        current = if (current == null || current == file) null else current.nextSibling
    }
    return null
}
