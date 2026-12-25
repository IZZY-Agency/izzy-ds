package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtEscapeStringTemplateEntry
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtLiteralStringTemplateEntry
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtParenthesizedExpression
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtStringTemplateExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtWhenExpression

/**
 * `DsHardcodedText`: a string literal with a letter in it that reaches a place the user reads or hears: a text call,
 * a text parameter, or a semantics property. Values from `stringResource(…)`, names and other calls are never judged.
 * Preview functions are left alone (their text is sample input). A file with a syntax error gets nothing:
 * [ParseHealthAnalyzer] reports it, and the adapter runs it again on the next engine.
 */
object HardcodedTextAnalyzer {
    fun analyze(file: KtFile): List<Violation> {
        if (firstErrorElement(file) != null) return emptyList()
        val sinks = TextSinks(file)
        val objects = ObjectLabels()
        val found = mutableListOf<Violation>()
        forEachCodeElement(file) { element ->
            val values = when (element) {
                is KtCallExpression -> sinks.arguments(element)
                is KtBinaryExpression -> listOfNotNull(sinks.semanticsValue(element))
                else -> emptyList()
            }
            if (values.isEmpty() || isInPreview(element, sinks)) return@forEachCodeElement
            for (literal in values.flatMap(::literalsAt)) {
                found += Violation.at(RuleIds.HARDCODED_TEXT, literal, hardcodedTextMessage(literal.text), objects)
            }
        }
        return found
    }

    /**
     * The literals with a letter that [value] passes on unchanged, each as written: [value] itself, or the branches
     * of an `if`, `when` or `?:` and the operands of a `+`, through parentheses. Calls and names pass nothing.
     */
    private fun literalsAt(value: KtExpression): List<KtExpression> {
        val literals = mutableListOf<KtExpression>()
        val pending = ArrayList<KtExpression?>()
        pending.add(value)
        while (pending.isNotEmpty()) {
            val written = pending.removeAt(pending.lastIndex) ?: continue
            var inner: KtExpression? = written
            while (inner is KtParenthesizedExpression) inner = inner.expression
            when (inner) {
                is KtStringTemplateExpression -> if (hasLetter(inner)) literals += written
                is KtIfExpression -> pending.addAll(listOf(inner.`else`, inner.then))
                is KtWhenExpression -> pending.addAll(inner.entries.map { it.expression }.asReversed())
                is KtBlockExpression -> pending.add(inner.statements.lastOrNull())
                is KtBinaryExpression -> if (inner.operationToken == KtTokens.ELVIS || inner.operationToken == KtTokens.PLUS) {
                    pending.addAll(listOf(inner.right, inner.left))
                }
            }
        }
        return literals
    }

    /** True when the literal parts of [template], escapes decoded, hold a Unicode letter; `${…}` parts don't count. */
    private fun hasLetter(template: KtStringTemplateExpression): Boolean {
        val text = template.entries.joinToString("") { entry ->
            when (entry) {
                is KtEscapeStringTemplateEntry -> entry.unescapedValue
                is KtLiteralStringTemplateEntry -> entry.text
                else -> ""
            }
        }
        return LETTER.containsMatchIn(text)
    }

    /** True inside a function whose annotations name a preview (`@Preview`, `@PreviewLightDark`, `@ThemePreviews`). */
    private fun isInPreview(element: PsiElement, sinks: TextSinks): Boolean {
        var current: PsiElement? = element.parent
        while (current != null && current !is KtFile) {
            if (current is KtNamedFunction && sinks.isPreview(current)) return true
            current = current.parent
        }
        return false
    }
}

/** Finds the values a file shows as text, reading every callee as [Names] resolves it. */
private class TextSinks(file: KtFile) {
    private val names = Names(file)

    /** The arguments of [call] that show text: a text call's sink positions and names, and text parameters. */
    fun arguments(call: KtCallExpression): List<KtExpression> {
        if (calleeName(call) == null) return emptyList()
        val callee = names.callee(call)
        val sink = callee?.let { sinkName(call, it) }?.let { TEXT_SINKS.getValue(it) }
        val values = mutableListOf<KtExpression>()
        var position = 0
        for (argument in call.valueArguments) {
            val named = argument.getArgumentName()?.asName?.asString()
            val shown = when {
                named == null -> sink != null && position++ in sink.positions
                named == ANIMATION_LABEL && isComposeAnimation(callee) -> false
                else -> named in TEXT_PARAMETERS || (sink != null && named in sink.parameters)
            }
            if (shown) argument.getArgumentExpression()?.let { values += it }
        }
        return values
    }

    /**
     * The value of `contentDescription = …` (or another spoken property) that sets a semantics property: the nearest
     * enclosing lambda that is not a [RECEIVERLESS_SCOPES] one is a `semantics { }` lambda, and no local
     * has the property's name.
     */
    fun semanticsValue(assignment: KtBinaryExpression): KtExpression? {
        if (assignment.operationToken != KtTokens.EQ) return null
        val target = assignment.left
        val property = when {
            target is KtNameReferenceExpression -> target.getReferencedName()
            target is KtDotQualifiedExpression && isOwnThis(target.receiverExpression, SEMANTICS_CALLS) ->
                (target.selectorExpression as? KtNameReferenceExpression)?.getReferencedName()
            else -> null
        }
        if (property == null || property !in SEMANTICS_TEXT_PROPERTIES) return null
        for ((lambda, owner) in names.enclosingLambdas(assignment)) {
            val callee = owner?.let(names::callee)
            if (isSemantics(callee)) {
                val local = if (target is KtNameReferenceExpression) names.binding(property, target) else null
                // A local comes before the lambda's receiver, wherever it is declared; a member of a class around it does not.
                val shadowed = local != null &&
                    (lambda.textRange.contains(local.textRange) || (local is KtProperty && local.isLocal && local.isVar))
                return assignment.right.takeIf { !shadowed }
            }
            if (!names.keepsReceiver(owner, lambda)) return null
        }
        return null
    }

    private fun isSemantics(callee: Callee?): Boolean =
        callee != null && callee.simpleName in SEMANTICS_CALLS && callee.names(SEMANTICS_PACKAGE, callee.simpleName)

    /** True when [function] carries a preview annotation, as written or as its import names it. */
    fun isPreview(function: KtNamedFunction): Boolean = function.annotationEntries.any { entry ->
        val written = entry.shortName?.asString() ?: return@any false
        val imported = names.imports[written]?.substringAfterLast('.')
        written.contains(PREVIEW_MARK) || imported?.contains(PREVIEW_MARK) == true
    }

    /** The [TEXT_SINKS] key [call] is, or null when it is some other call of that name. */
    private fun sinkName(call: KtCallExpression, callee: Callee): String? {
        val sink = callee.simpleName
        if (sink !in TEXT_SINKS) return null
        return sink.takeIf {
            when (sink) {
                SHOW_SNACKBAR -> callee.isUnder(ANDROIDX_PREFIX)
                MAKE_TEXT -> callee.isMemberOf(TOAST_OWNER.first, TOAST_OWNER.second, MAKE_TEXT)
                APPEND -> !callee.exact && isInAnnotatedStringBuilder(call)
                else -> when (val receiver = callee.receiver) {
                    null -> callee.isUnder(ANDROIDX_PREFIX)
                    is Path.Static -> receiver.isPackage && callee.name.startsWith(ANDROIDX_PREFIX)
                    else -> false
                }
            }
        }
    }

    /**
     * True when [callee] is one of Compose's [ANIMATION_FUNCTIONS]: bare or on a value (`state.transition.animateFloat`),
     * or imported or qualified from the `androidx.compose.animation…` packages. Another package makes it another function.
     */
    private fun isComposeAnimation(callee: Callee?): Boolean {
        if (callee == null || callee.simpleName !in ANIMATION_FUNCTIONS) return false
        if (!callee.isUnder("$ANIMATION_PACKAGE.")) return false
        // A top-level one is never called on a value: `foreign.animateFloatAsState(…)` is some other function.
        val topLevel = ANIMATE_AS_STATE.matches(callee.simpleName) || callee.simpleName in TOP_LEVEL_ANIMATION_FUNCTIONS
        return !topLevel || callee.receiver !is Path.Value
    }

    /** `this` without a label, or labelled with one of [labels]. */
    private fun isOwnThis(receiver: KtExpression?, labels: Set<String>): Boolean {
        if (receiver !is KtThisExpression) return false
        val label = receiver.getLabelName()
        return label == null || label in labels
    }

    /**
     * True when the builder that receives a bare or `this.` `append` is `buildAnnotatedString`: walking out through
     * the lambdas around it, the annotated builder's own scopes (`withStyle { }`) and [RECEIVERLESS_SCOPES] keep the
     * receiver; any other lambda (`buildString { }`, `apply { }`) may bring its own, so the walk stops there.
     */
    private fun isInAnnotatedStringBuilder(call: KtCallExpression): Boolean {
        val receiver = (call.parent as? KtQualifiedExpression)?.takeIf { it.selectorExpression == call }?.receiverExpression
        if (receiver != null && !isOwnThis(receiver, setOf(ANNOTATED_STRING_BUILDER))) return false
        for ((lambda, owner) in names.enclosingLambdas(call)) {
            val callee = owner?.let(names::callee)
            if (callee != null && callee.simpleName == ANNOTATED_STRING_BUILDER &&
                callee.names(ANNOTATED_STRING_PACKAGE, ANNOTATED_STRING_BUILDER)
            ) {
                return true
            }
            val builderScope = callee != null && callee.simpleName in ANNOTATED_STRING_SCOPES &&
                callee.isUnder(ANNOTATED_STRING_PACKAGE)
            if (!builderScope && !names.keepsReceiver(owner, lambda)) return false
        }
        return false
    }
}
