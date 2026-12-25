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
import org.jetbrains.kotlin.psi.KtParameterList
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
            val index = holes.binarySearchBy(offset) { it.first }
            return offset in range && index < 0 && holes.getOrNull(-index - 2)?.contains(offset) != true
        }
    }

    private val scopes = HashMap<String, List<Scope>>()
    private val bodies = HashMap<KtClassOrObject, List<IntRange>>()

    /** The parameter or local that the bare [name] reads at [at]; null when it is none, and for `it`, which any lambda can bind unwritten. */
    fun at(name: String, at: PsiElement): KtNamedDeclaration? {
        val known = scopes.getOrPut(name) {
            if (name == IMPLICIT_LAMBDA_PARAMETER) emptyList() else linked(declarations(name).mapNotNull(::scopeOf))
        }
        if (known.isEmpty()) return null
        val offset = at.textRange.startOffset
        var low = 0
        var high = known.size
        while (low < high) {
            val middle = (low + high) / 2
            if (known[middle].range.first <= offset) low = middle + 1 else high = middle
        }
        return generateSequence(known.getOrNull(low - 1)) { it.outer }.firstOrNull { it.holds(offset) }?.declaration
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
            if (parameter != null) ownerOf(parameter)?.let { Scope(declaration, rangeOf(it)) } else whole?.let { Scope(declaration, after(it)) }
        }
        declaration is KtProperty && declaration.isLocal -> Scope(declaration, after(declaration))
        else -> null
    }

    /** From the end of [local] to the end of its block; the condition of `do { … } while (…)` sees the block's locals too. */
    private fun after(local: PsiElement): IntRange {
        val block = local.parent
        val loop = (block.parent?.parent as? KtDoWhileExpression)?.takeIf { it.body === block }
        return local.textRange.endOffset until (loop ?: block).textRange.endOffset
    }

    private fun parameterScope(parameter: KtParameter): Scope? {
        // The defaults up to its own do not see a parameter.
        val before = (parameter.parent as? KtParameterList)?.let { it.textRange.startOffset until parameter.textRange.endOffset }
        val constructed = constructedBy(parameter) ?: return ownerOf(parameter)?.let { Scope(parameter, rangeOf(it), listOfNotNull(before)) }
        // A `val` one is a member in the class's body, where a lambda's receiver comes before it.
        val body = constructed.body
        if (parameter.hasValOrVar() && body != null) {
            return Scope(parameter, constructed.textRange.startOffset until body.textRange.startOffset, listOfNotNull(before))
        }
        return Scope(parameter, rangeOf(constructed), listOfNotNull(before) + bodiesOf(constructed))
    }

    /** What the parameter of a function, a lambda, a setter, a loop or a `catch` is visible in; null for a name in a function type. */
    private fun ownerOf(parameter: KtParameter): PsiElement? {
        val owner = generateSequence(parameter.parent) { it.parent }.firstOrNull {
            it is KtNamedFunction || it is KtFunctionLiteral || it is KtPropertyAccessor || it is KtSecondaryConstructor ||
                it is KtForExpression || it is KtCatchClause || it is KtFunctionType || it is KtClassOrObject || it is KtProperty
        }
        return when (owner) {
            is KtForExpression -> owner.body
            is KtFunctionType, is KtClassOrObject, is KtProperty -> null
            else -> owner
        }
    }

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
        fun isLocal(declaration: KtNamedDeclaration): Boolean = declaration.name != IMPLICIT_LAMBDA_PARAMETER && when (declaration) {
            is KtParameter -> constructedBy(declaration) == null
            is KtProperty -> declaration.isLocal
            else -> declaration is KtDestructuringDeclarationEntry
        }

        /** The class whose primary constructor [parameter] is of. */
        private fun constructedBy(parameter: KtParameter): KtClassOrObject? =
            (parameter.parent?.parent as? KtPrimaryConstructor)?.parent as? KtClassOrObject
    }
}
