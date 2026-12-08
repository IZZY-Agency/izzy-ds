package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtConstructor
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtObjectDeclaration
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtPropertyAccessor
import org.jetbrains.kotlin.psi.KtScript
import org.jetbrains.kotlin.psi.KtSecondaryConstructor

/**
 * The declarations enclosing [element], outermost first and joined with `.`, or null at file level. It is the part of
 * a finding's baseline identity that says where it is, so declarations that can coexist in a file never share it:
 * - a class, object or local variable is its name, unquoted (`` `is` `` gives `is`);
 * - a function is `(Receiver).name<TypeParameters>(Types)where(Constraints)`, with only the parts it has;
 *   a `vararg` parameter is `vararg:Type`, an extension property is `(Receiver).name`, and a `context(…)` list comes
 *   first;
 * - an accessor adds `<get>` or `<set>`;
 * - a secondary constructor is `<init>(Types)`; the primary one adds nothing (`class A(val d: Dp = 1.dp)` gives `A.d`);
 * - an anonymous object is `<object:Supertypes>`, and a later one with the same label in the same declaration gets
 *   `#1`, `#2`, …;
 * - lambdas and scripts add nothing.
 * Types are as written, without whitespace or comments. [objects] caches the anonymous objects' labels of one file.
 */
fun enclosingSymbol(element: PsiElement, objects: ObjectLabels = ObjectLabels()): String? {
    val names = enclosing(element).mapNotNull { segment(it, objects) }.toList()
    return if (names.isEmpty()) null else names.asReversed().joinToString(".")
}

/** [element]'s parents up to the file, nearest first. */
private fun enclosing(element: PsiElement): Sequence<PsiElement> =
    generateSequence(element.parent) { it.parent }.takeWhile { it !is KtFile }

/** What [element] adds to the symbols inside it, or null when it adds nothing. */
private fun segment(element: PsiElement, objects: ObjectLabels): String? = when {
    element is KtPropertyAccessor -> if (element.isGetter) "<get>" else "<set>"
    element is KtSecondaryConstructor -> "<init>" + parameterTypes(element.valueParameters)
    element is KtObjectDeclaration && element.isObjectLiteral() -> objects.of(element)
    element is KtScript || element is KtFunctionLiteral || element is KtConstructor<*> -> null
    element is KtNamedDeclaration -> element.name?.let { signature(element, it) }
    else -> null
}

private fun signature(declaration: KtNamedDeclaration, name: String): String {
    if (declaration !is KtCallableDeclaration || declaration is KtParameter) return name
    return buildString {
        append(compactText(contextList(declaration)))
        declaration.receiverTypeReference?.let { append('(').append(compactText(it)).append(").") }
        append(name)
        append(compactText(declaration.typeParameterList))
        if (declaration is KtNamedFunction) append(parameterTypes(declaration.valueParameters))
        declaration.typeConstraintList?.let { append("where(").append(compactText(it)).append(')') }
    }
}

/**
 * A callable's `context(…)` list, or null. It is found by its place (ahead of `fun`, `val` or `var`) and its text,
 * because the engines' parsers give it different PSI types.
 */
private fun contextList(declaration: KtCallableDeclaration): PsiElement? =
    generateSequence(declaration.firstChild) { it.nextSibling }
        .takeWhile { it.node.elementType !in DECLARATION_KEYWORDS }
        .flatMap { if (it == declaration.modifierList) it.children.asSequence() else sequenceOf(it) }
        .firstOrNull { it.text.startsWith("context") }

private val DECLARATION_KEYWORDS = setOf(KtTokens.FUN_KEYWORD, KtTokens.VAL_KEYWORD, KtTokens.VAR_KEYWORD)

private fun parameterTypes(parameters: List<KtParameter>): String =
    parameters.joinToString(",", "(", ")") {
        (if (it.isVarArg) "vararg:" else "") + compactText(it.typeReference)
    }

/** [element]'s source without whitespace or comments, so laying a signature out again changes no identity. */
private fun compactText(element: PsiElement?): String {
    val text = StringBuilder()
    val pending = ArrayList<PsiElement>()
    element?.let(pending::add)
    while (pending.isNotEmpty()) {
        val next = pending.removeAt(pending.lastIndex)
        val type = next.node.elementType
        if (type in KtTokens.WHITESPACES || type in KtTokens.COMMENTS) continue
        var child = next.lastChild
        if (child == null) text.append(next.text)
        while (child != null) {
            pending.add(child)
            child = child.prevSibling
        }
    }
    return text.toString()
}

/**
 * The labels of anonymous objects, numbered in document order among those with the same supertypes inside the same
 * declaration. Each declaration's objects are numbered once.
 */
class ObjectLabels {
    private val labels = HashMap<PsiElement, String>()

    internal fun of(literal: KtObjectDeclaration): String {
        labels[literal]?.let { return it }
        val scope = owner(literal)
        val seen = HashMap<String, Int>()
        forEachCodeElement(scope) {
            if (it is KtObjectDeclaration && it.isObjectLiteral() && owner(it) == scope) {
                val label = label(it)
                val index = seen.merge(label, 1, Int::plus)!! - 1
                labels[it] = if (index == 0) label else "$label#$index"
            }
        }
        return labels.getValue(literal)
    }

    /** The nearest parent that adds to a symbol, or the file. */
    private fun owner(element: PsiElement): PsiElement =
        enclosing(element).firstOrNull(::addsToSymbols) ?: element.containingFile

    private fun addsToSymbols(element: PsiElement): Boolean = when (element) {
        is KtPropertyAccessor, is KtSecondaryConstructor -> true
        is KtObjectDeclaration -> element.isObjectLiteral() || element.name != null
        is KtScript, is KtFunctionLiteral, is KtConstructor<*> -> false
        is KtNamedDeclaration -> element.name != null
        else -> false
    }

    private fun label(literal: KtObjectDeclaration): String {
        val supertypes = literal.superTypeListEntries.joinToString(",") { compactText(it.typeReference) }
        return if (supertypes.isEmpty()) "<object>" else "<object:$supertypes>"
    }
}
