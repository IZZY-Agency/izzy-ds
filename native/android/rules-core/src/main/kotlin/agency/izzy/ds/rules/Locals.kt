package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.psi.KtCatchClause
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtDestructuringDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclarationEntry
import org.jetbrains.kotlin.psi.KtDoWhileExpression
import org.jetbrains.kotlin.psi.KtForExpression
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtFunctionType
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtPrimaryConstructor
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtPropertyAccessor
import org.jetbrains.kotlin.psi.KtSecondaryConstructor

/**
 * Which parameter or local variable a bare read names. Kotlin takes these before every receiver, import and top-level
 * declaration, so the text of the file settles it: a parameter in its function, lambda or loop body and in the defaults after
 * it, one of a primary constructor in the class's header and, when it is no property, initializers, a local after its declaration
 * to the end of its block. It says nothing of any other name, nor of a call. [declarations] are the file's, by name.
 *
 * The scopes of one name are nested or apart: they are put in order once, and a read is a binary search among them.
 */
internal class Locals(private val declarations: (String) -> List<KtNamedDeclaration>) {
    /** [range] without its [holes], in order and apart, with the nearest scope of the same name [outer] to it. */
    private class Scope(val declaration: KtNamedDeclaration, val range: IntRange, val holes: List<IntRange> = emptyList()) {
        var outer: Scope? = null

        fun holds(offset: Int): Boolean {
            if (offset !in range || holes.isEmpty()) return offset in range
            val index = holes.binarySearchBy(offset) { it.first }
            return index < 0 && holes.getOrNull(-index - 2)?.contains(offset) != true
        }
    }

    private val scopes = HashMap<String, List<Scope>>()
    private val ends = HashMap<PsiElement, Int>()
    private val bodies = HashMap<KtClassOrObject, List<IntRange>>()

    /** The parameter or local that the bare [name] reads at [at]; null when it is none, and for `it`, which any lambda can bind unwritten. */
    fun at(name: String, at: PsiElement): KtNamedDeclaration? {
        val known = scopes.getOrPut(name) {
            val found = if (name == IMPLICIT_LAMBDA_PARAMETER) emptyList() else declarations(name)
            // Most names have one declaration, or none here.
            if (found.size > 1) linked(found.mapNotNull(::scopeOf)) else found.firstOrNull()?.let(::scopeOf)?.let(::listOf).orEmpty()
        }
        if (known.isEmpty()) return null
        val offset = at.textRange.startOffset
        var low = 0
        var high = known.size
        while (low < high) {
            val middle = (low + high) / 2
            if (known[middle].range.first <= offset) low = middle + 1 else high = middle
        }
        var scope = known.getOrNull(low - 1)
        while (scope != null && !scope.holds(offset)) scope = scope.outer
        return scope?.declaration
    }

    private fun linked(scopes: List<Scope>): List<Scope> {
        val sorted = scopes.sortedWith(compareBy({ it.range.first }, { -it.range.last }))
        val open = ArrayList<Scope>()
        for (scope in sorted) {
            while (open.isNotEmpty() && scope.range.first !in open.last().range) open.removeAt(open.lastIndex)
            scope.outer = open.lastOrNull()
            open.add(scope)
        }
        return sorted
    }

    private fun scopeOf(declaration: KtNamedDeclaration): Scope? = when {
        declaration is KtParameter -> parameterScope(declaration)
        declaration is KtDestructuringDeclarationEntry -> {
            // `{ (a, b) -> … }` and `for ((a, b) in …)` are parameters; `val (a, b) = …` is a local.
            val whole = declaration.parent as? KtDestructuringDeclaration
            val parameter = whole?.parent as? KtParameter
            if (parameter != null) parameterScope(parameter)?.let { Scope(declaration, it.range) } else whole?.let { Scope(declaration, after(it)) }
        }
        declaration is KtProperty && declaration.isLocal -> Scope(declaration, after(declaration))
        else -> null
    }

    /** From the end of [local] to the end of its block; the condition of `do { … } while (…)` sees the block's locals too. */
    private fun after(local: PsiElement): IntRange {
        val end = ends.getOrPut(local.parent) {
            val block = local.parent
            ((block.parent?.parent as? KtDoWhileExpression)?.takeIf { it.body === block } ?: block).textRange.endOffset
        }
        return local.textRange.endOffset until end
    }

    /** From the end of [parameter], since its own default and those before it do not see it, to the end of what it belongs to. */
    private fun parameterScope(parameter: KtParameter): Scope? {
        val constructed = constructedBy(parameter) ?: return ownerOf(parameter)?.let { owner ->
            Scope(parameter, if (owner is KtForExpression) bodyOf(owner) else parameter.textRange.endOffset until owner.textRange.endOffset)
        }
        // A `val` one is a member in the class's body, where a lambda's receiver comes before it.
        val body = constructed.body
        val end = if (parameter.hasValOrVar() && body != null) body.textRange.startOffset else constructed.textRange.endOffset
        return Scope(parameter, parameter.textRange.endOffset until end, bodiesOf(constructed))
    }

    /** A loop's variable is not visible in what it runs over. */
    private fun bodyOf(loop: KtForExpression): IntRange = loop.body?.let(::rangeOf) ?: IntRange.EMPTY

    /** The function, lambda, setter, loop or `catch` that [parameter] is of; null for a name in a function type. */
    private fun ownerOf(parameter: KtParameter): PsiElement? = generateSequence(parameter.parent) { it.parent }.firstOrNull {
        it is KtNamedFunction || it is KtFunctionLiteral || it is KtPropertyAccessor || it is KtSecondaryConstructor ||
            it is KtForExpression || it is KtCatchClause || it is KtFunctionType || it is KtClassOrObject || it is KtProperty
    }?.takeUnless { it is KtFunctionType || it is KtClassOrObject || it is KtProperty }

    /** What of [owner] runs later than its construction, where a constructor's parameter is gone. */
    private fun bodiesOf(owner: KtClassOrObject): List<IntRange> = bodies.getOrPut(owner) {
        owner.declarations.flatMap { member ->
            if (member is KtProperty) listOfNotNull(member.getter, member.setter)
            else listOfNotNull(member.takeIf { it is KtNamedFunction || it is KtSecondaryConstructor || it is KtClassOrObject })
        }.map(::rangeOf)
    }

    private fun rangeOf(element: PsiElement): IntRange = element.textRange.let { it.startOffset until it.endOffset }

    companion object {
        /**
         * True for what only [at] can find: a local, or a parameter that is not a primary constructor's. That one can be a
         * property, or be handed to a supertype that has a property of its name.
         */
        fun isLocal(declaration: KtNamedDeclaration): Boolean = when (declaration) {
            is KtParameter -> constructedBy(declaration) == null
            is KtProperty -> declaration.isLocal
            else -> declaration is KtDestructuringDeclarationEntry
        }

        /** The class whose primary constructor [parameter] is of. */
        private fun constructedBy(parameter: KtParameter): KtClassOrObject? =
            (parameter.parent?.parent as? KtPrimaryConstructor)?.parent as? KtClassOrObject
    }
}
