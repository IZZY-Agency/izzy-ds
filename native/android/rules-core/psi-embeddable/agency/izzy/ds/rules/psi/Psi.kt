package agency.izzy.ds.rules.psi

import org.jetbrains.kotlin.psi.KtFile

// The detekt 1.23.8 engine (v1) parses with kotlin-compiler-embeddable 2.0.21, which relocates IntelliJ's PSI to
// org.jetbrains.kotlin.com.intellij. rules-core names PSI types only through these aliases, so the same rule source
// compiles against each engine's parser.
typealias PsiElement = org.jetbrains.kotlin.com.intellij.psi.PsiElement
typealias PsiErrorElement = org.jetbrains.kotlin.com.intellij.psi.PsiErrorElement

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
