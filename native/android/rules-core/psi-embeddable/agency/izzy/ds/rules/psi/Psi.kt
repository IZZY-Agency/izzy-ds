package agency.izzy.ds.rules.psi

import org.jetbrains.kotlin.com.intellij.psi.util.PsiTreeUtil
import org.jetbrains.kotlin.psi.KtFile

// The detekt 1.23.8 engine (v1) parses with kotlin-compiler-embeddable 2.0.21, which relocates IntelliJ's PSI to
// org.jetbrains.kotlin.com.intellij. rules-core names PSI types only through these aliases, so the same rule source
// compiles against each engine's parser.
typealias PsiElement = org.jetbrains.kotlin.com.intellij.psi.PsiElement
typealias PsiErrorElement = org.jetbrains.kotlin.com.intellij.psi.PsiErrorElement

/** The first syntax error in document order, or null when the parser read the whole file. */
fun firstErrorElement(file: KtFile): PsiErrorElement? = PsiTreeUtil.findChildOfType(file, PsiErrorElement::class.java)
