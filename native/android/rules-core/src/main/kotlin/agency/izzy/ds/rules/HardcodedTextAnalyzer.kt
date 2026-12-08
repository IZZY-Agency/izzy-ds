package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtEscapeStringTemplateEntry
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtLiteralStringTemplateEntry
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtParenthesizedExpression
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
            if (values.isEmpty() || isInPreview(element)) return@forEachCodeElement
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
    private fun isInPreview(element: PsiElement): Boolean {
        var current: PsiElement? = element.parent
        while (current != null && current !is KtFile) {
            if (current is KtNamedFunction &&
                current.annotationEntries.any { it.shortName?.asString()?.contains(PREVIEW_MARK) == true }
            ) {
                return true
            }
            current = current.parent
        }
        return false
    }
}

/** Finds the values a file shows as text. */
private class TextSinks(file: KtFile) {
    /** Explicit, non-star imports by the name they bring into the file → their full name. */
    private val imports: Map<String, String> = file.importDirectives
        .filter { !it.isAllUnder && it.importedFqName != null }
        .associate { (it.aliasName ?: it.importedFqName!!.shortName().asString()) to it.importedFqName!!.asString() }

    /** The arguments of [call] that show text: a text call's sink positions and names, and text parameters. */
    fun arguments(call: KtCallExpression): List<KtExpression> {
        val name = calleeName(call) ?: return emptyList()
        val sink = sinkName(call, name)?.let { TEXT_SINKS.getValue(it) }
        val values = mutableListOf<KtExpression>()
        var position = 0
        for (argument in call.valueArguments) {
            val named = argument.getArgumentName()?.asName?.asString()
            val shown = when {
                named == null -> sink != null && position++ in sink.positions
                named == ANIMATION_LABEL && isComposeAnimation(call, name) -> false
                else -> named in TEXT_PARAMETERS || (sink != null && named in sink.parameters)
            }
            if (shown) argument.getArgumentExpression()?.let { values += it }
        }
        return values
    }

    /** The value of `contentDescription = …` (or another spoken property) inside a `semantics { }` lambda. */
    fun semanticsValue(assignment: KtBinaryExpression): KtExpression? {
        if (assignment.operationToken != KtTokens.EQ) return null
        val target = assignment.left
        val property = when {
            target is KtNameReferenceExpression -> target.getReferencedName()
            target is KtDotQualifiedExpression && isOwnThis(target.receiverExpression, SEMANTICS_CALLS) ->
                (target.selectorExpression as? KtNameReferenceExpression)?.getReferencedName()
            else -> null
        }
        if (property !in SEMANTICS_TEXT_PROPERTIES) return null
        val lambda = generateSequence(assignment.parent) { it.parent }.firstOrNull { it is KtLambdaExpression }
        val owner = (lambda as? KtLambdaExpression)?.let(RawValueAnalyzer::lambdaOwner)
        return assignment.right.takeIf { calleeName(owner) in SEMANTICS_CALLS }
    }

    /** The [TEXT_SINKS] key [call] is, or null when it is some other call of that name. */
    private fun sinkName(call: KtCallExpression, name: String): String? {
        val receiver = (call.parent as? KtQualifiedExpression)?.takeIf { it.selectorExpression == call }?.receiverExpression
        val local = imports[name]
        val sink = local?.substringAfterLast('.') ?: name
        if (sink !in TEXT_SINKS) return null
        return sink.takeIf {
            when (sink) {
                "showSnackbar" -> receiver != null
                MAKE_TEXT -> receiver != null && isToast(qualifiedName(receiver))
                APPEND -> (receiver == null || isOwnThis(receiver, setOf(ANNOTATED_STRING_BUILDER))) &&
                    isInAnnotatedStringBuilder(call)
                else -> if (receiver != null) {
                    qualifiedName(receiver)?.startsWith(ANDROIDX_PREFIX) == true
                } else {
                    local == null || local.startsWith(ANDROIDX_PREFIX)
                }
            }
        }
    }

    /**
     * True when [call] is one of Compose's [ANIMATION_FUNCTIONS]: bare (as the file's imports read it, an alias
     * included), qualified by its `androidx.compose.animation…` package, or called on a value (`transition.animateFloat`).
     * A package other than Compose's, by import or qualifier, makes it another function.
     */
    private fun isComposeAnimation(call: KtCallExpression, name: String): Boolean {
        val imported = imports[name]
        if (imported?.substringAfterLast('.') !in ANIMATION_FUNCTIONS && name !in ANIMATION_FUNCTIONS) return false
        val receiver = (call.parent as? KtQualifiedExpression)?.takeIf { it.selectorExpression == call }?.receiverExpression
        if (receiver == null) return imported == null || imported.startsWith("$ANIMATION_PACKAGE.")
        if (name !in ANIMATION_FUNCTIONS) return false
        val owner = qualifiedName(receiver)?.split('.')
        val isPackage = owner != null && owner.size > 1 && owner.all { it.firstOrNull()?.isLowerCase() == true }
        return !isPackage || owner!!.joinToString(".").startsWith(ANIMATION_PACKAGE)
    }

    private fun isToast(owner: String?): Boolean {
        if (owner == null) return false
        val imported = imports[owner.substringBefore('.')]
        val full = if (imported != null) imported + owner.removePrefix(owner.substringBefore('.')) else null
        val toast = "${TOAST_OWNER.first}.${TOAST_OWNER.second}"
        return if (full != null) full == toast else owner == TOAST_OWNER.second || owner == toast
    }

    /** `this` without a label, or labelled with one of [labels]. */
    private fun isOwnThis(receiver: KtExpression?, labels: Set<String>): Boolean {
        if (receiver !is KtThisExpression) return false
        val label = receiver.getLabelName()
        return label == null || label in labels
    }

    /** True when an enclosing lambda, within the same declaration, is a `buildAnnotatedString { }` lambda. */
    private fun isInAnnotatedStringBuilder(call: KtCallExpression): Boolean {
        var current: PsiElement? = call.parent
        while (current != null && current !is KtNamedFunction && current !is KtClassOrObject && current !is KtFile) {
            if (current is KtLambdaExpression && calleeName(RawValueAnalyzer.lambdaOwner(current)) == ANNOTATED_STRING_BUILDER) {
                return true
            }
            current = current.parent
        }
        return false
    }
}
