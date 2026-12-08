package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.KtNodeTypes
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtImportList
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtPackageDirective
import org.jetbrains.kotlin.psi.KtParenthesizedExpression
import org.jetbrains.kotlin.psi.KtPrefixExpression
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtValueArgument
import org.jetbrains.kotlin.psi.KtValueArgumentList

/**
 * `DsRawValue`: design values written as literals or built from raw parts instead of taken from the registry.
 * Generated token files never reach it: the adapter leaves them out of detekt's `--input`. A file with a syntax error
 * gets nothing: [ParseHealthAnalyzer] reports it, and the adapter runs it again on the next engine, whose findings
 * replace this one's.
 */
object RawValueAnalyzer {
    fun analyze(file: KtFile): List<Violation> {
        if (firstErrorElement(file) != null) return emptyList()
        val found = mutableListOf<Violation>()
        val objects = ObjectLabels()
        fun flag(element: PsiElement) {
            found += Violation.at(RuleIds.RAW_VALUE, element, rawValueMessage(element.text), objects)
        }
        val colorSources = lazy { ColorSources(namedDeclarations(file)) }
        val colors = { colorSources.value }
        val androidColorImported = file.importDirectives.any {
            it.importedFqName?.asString() == ANDROID_COLOR && it.aliasName == null
        }

        val foreignColorImported = foreignColorImported(file)

        forEachCodeElement(file) { element ->
            when (element) {
                is KtQualifiedExpression ->
                    if (isRawUnit(element) || isNamedValue(element, androidColorImported) || isRawFactoryCall(element)) {
                        flag(element)
                    }
                is KtCallExpression -> rawArguments(element, colors, foreignColorImported, ::flag)
                is KtBinaryExpression -> element.right?.takeIf { isKeyframesTiming(element) }?.let(::flag)
            }
        }
        return found
    }

    /** True when [file] imports a `Color` other than Compose's, which a bare `Color(…)` then names. */
    internal fun foreignColorImported(file: KtFile): Boolean = file.importDirectives.any {
        val name = it.importedFqName
        it.aliasName == null && !it.isAllUnder && name != null &&
            name.shortName().asString() == COLOR_OWNER && name.asString() != COMPOSE_COLOR
    }

    /**
     * True when this rule judges [expression] by itself, whether it flags it or finds it neutral: a numeric literal,
     * `<x>.dp`/`.sp`/`.em`, a named value (`Color.Red`, `Color.Transparent`), a raw factory (`Color.hsv(…)`) or a
     * Compose value constructor (`Dp(4f)`, `Color(0)`), through parentheses and signs. `DsTokenUse` leaves these here,
     * so a value is never reported twice.
     */
    internal fun judgesValue(expression: KtExpression?, foreignColorImported: Boolean): Boolean {
        val value = unwrapAmount(expression)
        if (isNumericLiteral(value)) return true
        val call = value as? KtCallExpression ?: (value as? KtDotQualifiedExpression)?.selectorExpression as? KtCallExpression
        val constructor = calleeName(call)
        if (call != null && constructor in RAW_VALUE_CONSTRUCTORS) {
            return isComposeConstructor(call, constructor!!, foreignColorImported)
        }
        if (value !is KtDotQualifiedExpression) return false
        val selector = value.selectorExpression
        if (selector is KtNameReferenceExpression && selector.getReferencedName() in RAW_UNIT_PROPERTIES) return true
        if (selector is KtNameReferenceExpression && selector.getReferencedName() != COMPANION &&
            valueOwner(value.receiverExpression) != null
        ) {
            return true
        }
        return isRawFactoryCall(value)
    }

    /** What a call flags: itself for a raw-value constructor, else the raw amounts among its arguments. */
    private fun rawArguments(
        expression: KtCallExpression,
        colors: () -> ColorSources,
        foreignColorImported: Boolean,
        flag: (PsiElement) -> Unit,
    ) {
        val name = calleeName(expression)
        when {
            name != null && name in RAW_VALUE_CONSTRUCTORS -> {
                if (isComposeConstructor(expression, name, foreignColorImported) &&
                    !isZeroConstruction(expression, name)
                ) {
                    flag(expression)
                }
            }
            name in LITERAL_ARGUMENT_CALLS -> expression.valueArguments
                .mapNotNull { it.getArgumentExpression() }
                .filter(::isRawNumber)
                .forEach(flag)
            name == "copy" && isMemberCall(expression) -> {
                val receiver = (expression.parent as KtQualifiedExpression).receiverExpression
                val colorReceiver by lazy { colors().isColor(receiver) }
                expression.valueArguments
                    .filterIndexed { index, argument ->
                        // The receiver is resolved only for a positional argument that would be flagged.
                        if (!isRawNumber(argument.getArgumentExpression())) return@filterIndexed false
                        val parameter = argument.getArgumentName()?.asName?.asString()
                            ?: COPY_CHANNEL_PARAMETERS.getOrNull(index)?.takeIf { colorReceiver }
                        parameter in COPY_CHANNEL_PARAMETERS
                    }
                    .forEach(flag)
            }
        }
    }

    /**
     * True unless the call is some other type of the same name: a qualified one must be in the constructor's Compose
     * package (`java.awt.Color(…)` isn't), and a bare `Color` in a file that imports another `Color` is that one.
     */
    private fun isComposeConstructor(call: KtCallExpression, name: String, foreignColorImported: Boolean): Boolean {
        if (!isMemberCall(call)) return name != COLOR_OWNER || !foreignColorImported
        val receiver = (call.parent as KtQualifiedExpression).receiverExpression
        return qualifiedName(receiver) == CONSTRUCTOR_PACKAGES[name]
    }

    /** `<x>.dp`, `<x>.sp` or `<x>.em`, unless `<x>` is a zero literal (`0.dp`, `0.0F.em`). */
    private fun isRawUnit(expression: KtQualifiedExpression): Boolean {
        val unit = expression.selectorExpression as? KtNameReferenceExpression ?: return false
        return unit.getReferencedName() in RAW_UNIT_PROPERTIES && !isZeroLiteral(expression.receiverExpression)
    }

    /**
     * `Color.Red`, `FontWeight.Bold`, `FontFamily.Monospace`: a named member of a design-value owner, also through
     * `Companion` or the owner's fully qualified name. `Companion` itself is never a value. `android.graphics.Color`
     * (fully qualified, or a bare `Color` when the file imports it without an alias) has its own neutral members.
     */
    private fun isNamedValue(expression: KtQualifiedExpression, androidColorImported: Boolean): Boolean {
        if (expression !is KtDotQualifiedExpression) return false
        val member = (expression.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() ?: return false
        if (member == COMPANION) return false
        val receiver = expression.receiverExpression
        val owner = valueOwner(receiver) ?: return false
        val name = qualifiedName(receiver)?.removeSuffix(".$COMPANION")
        val android = name == ANDROID_COLOR || (owner == COLOR_OWNER && name == owner && androidColorImported)
        return member !in (if (android) ANDROID_COLOR_NEUTRAL else NAMED_VALUE_OWNERS.getValue(owner))
    }

    /** `Color.hsv(…)`, `Color.hsl(…)`: a raw-value factory called on its owner. */
    private fun isRawFactoryCall(expression: KtQualifiedExpression): Boolean {
        if (expression !is KtDotQualifiedExpression) return false
        val call = expression.selectorExpression as? KtCallExpression ?: return false
        val owner = valueOwner(expression.receiverExpression) ?: return false
        return calleeName(call) in RAW_VALUE_FACTORIES[owner].orEmpty()
    }

    /**
     * True when a raw-value constructor call builds a zero value, which is neutral: `Dp(0f)`, `TextUnit(0f, …)`,
     * `Color(0)`, `Color(0f, 0f, 0f, 0f)`. Every amount argument must be a zero literal ([CONSTRUCTOR_UNIT_PARAMETERS]
     * carry none), and [CONSTRUCTOR_ZERO_REQUIRES] must be set when there are several arguments.
     */
    private fun isZeroConstruction(call: KtCallExpression, constructor: String): Boolean {
        val arguments = call.valueArguments
        val units = CONSTRUCTOR_UNIT_PARAMETERS[constructor].orEmpty()
        val amounts = arguments.filterIndexed { index, argument -> units.none { isParameter(index, argument, it) } }
        if (amounts.isEmpty() || !amounts.all { isZeroLiteral(it.getArgumentExpression()) }) return false
        val required = CONSTRUCTOR_ZERO_REQUIRES[constructor] ?: return true
        return arguments.size == 1 ||
            arguments.withIndex().any { (index, argument) -> isParameter(index, argument, required) }
    }

    /** True when [argument], at [index], sets [parameter] (position, name): by its name, or by position if unnamed. */
    private fun isParameter(index: Int, argument: KtValueArgument, parameter: Pair<Int, String>): Boolean {
        val name = argument.getArgumentName()?.asName?.asString()
        return if (name != null) name == parameter.second else index == parameter.first
    }

    /** Every named declaration in [file], by name, for resolving a receiver by its same-file declarations. */
    private fun namedDeclarations(file: KtFile): Map<String, List<KtNamedDeclaration>> {
        val byName = mutableMapOf<String, MutableList<KtNamedDeclaration>>()
        forEachCodeElement(file) { element ->
            if (element is KtNamedDeclaration) {
                element.name?.let { byName.getOrPut(it) { mutableListOf() } += element }
            }
        }
        return byName
    }

    /**
     * `durationMillis = <literal>` or `delayMillis = <literal>`, bare or on the builder's `this`, whose nearest
     * enclosing lambda is a `keyframes { }` lambda.
     */
    private fun isKeyframesTiming(expression: KtBinaryExpression): Boolean {
        if (expression.operationToken != KtTokens.EQ) return false
        val target = builderProperty(expression.left) ?: return false
        if (target !in KEYFRAMES_TIMING_PROPERTIES || !isRawNumber(expression.right)) return false
        val lambda = generateSequence(expression.parent) { it.parent }.firstOrNull { it is KtLambdaExpression }
        return lambda is KtLambdaExpression && calleeName(lambdaOwner(lambda)) == KEYFRAMES_CALL
    }

    /** The name assigned to: `x`, `this.x` or `this@keyframes.x`; null for another object's property. */
    private fun builderProperty(target: KtExpression?): String? {
        if (target !is KtDotQualifiedExpression) return (target as? KtNameReferenceExpression)?.getReferencedName()
        val receiver = target.receiverExpression as? KtThisExpression ?: return null
        val label = receiver.getLabelName()
        if (label != null && label != KEYFRAMES_CALL) return null
        return (target.selectorExpression as? KtNameReferenceExpression)?.getReferencedName()
    }

    /** The call a lambda is an argument of: `keyframes { … }` or `keyframes({ … })`, parenthesised or not. */
    internal fun lambdaOwner(lambda: KtLambdaExpression): KtCallExpression? {
        var wrapped: PsiElement = lambda
        while (wrapped.parent is KtParenthesizedExpression) wrapped = wrapped.parent
        val argument = wrapped.parent as? KtValueArgument ?: return null
        val owner = argument.parent
        return (if (owner is KtValueArgumentList) owner.parent else owner) as? KtCallExpression
    }
}

/**
 * Calls [visit] on every element of the code under [root] in document order, skipping the package directive and
 * imports: those name packages and declarations (`import androidx.compose.ui.unit.dp`) and use no value. It keeps its
 * own stack, so a selector chain thousands of links long cannot overflow the thread's.
 */
internal fun forEachCodeElement(root: PsiElement, visit: (PsiElement) -> Unit) {
    val pending = ArrayList<PsiElement>()
    pending.add(root)
    while (pending.isNotEmpty()) {
        val element = pending.removeAt(pending.lastIndex)
        if (element is KtPackageDirective || element is KtImportList) continue
        visit(element)
        var child = element.lastChild
        while (child != null) {
            pending.add(child)
            child = child.prevSibling
        }
    }
}

/** The simple name a call is made by (`Color` in `Color(…)` and in `a.b.Color(…)`), or null for other callees. */
internal fun calleeName(call: KtCallExpression?): String? =
    (call?.calleeExpression as? KtNameReferenceExpression)?.getReferencedName()

/**
 * The dotted name an expression spells (`androidx.compose.ui.graphics.Color`), unquoted; null for anything else, and
 * for a name longer than any the rules match ([MAX_NAME_SEGMENTS]), so a long selector chain costs a bounded walk.
 */
internal fun qualifiedName(expression: KtExpression?): String? {
    val parts = ArrayList<String>()
    var current = expression
    while (current is KtDotQualifiedExpression) {
        parts.add((current.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() ?: return null)
        if (parts.size >= MAX_NAME_SEGMENTS) return null
        current = current.receiverExpression
    }
    parts.add((current as? KtNameReferenceExpression)?.getReferencedName() ?: return null)
    return parts.asReversed().joinToString(".")
}

/**
 * The owner a receiver names (`Color`), written bare or fully qualified, optionally followed by `.Companion`;
 * null for anything else, such as `other.Color`.
 */
internal fun valueOwner(receiver: KtExpression?): String? {
    val name = qualifiedName(receiver)?.removeSuffix(".$COMPANION") ?: return null
    val owner = name.substringAfterLast('.')
    if (owner !in NAMED_VALUE_OWNERS) return null
    return owner.takeIf { name == owner || VALUE_OWNER_PACKAGES[owner].orEmpty().any { name == "$it.$owner" } }
}

/** True when [call] is the selector of a qualified expression: `c.copy(…)`, not a bare `copy(…)`. */
internal fun isMemberCall(call: KtCallExpression): Boolean =
    (call.parent as? KtQualifiedExpression)?.selectorExpression == call

private val NUMERIC_CONSTANTS = setOf(KtNodeTypes.INTEGER_CONSTANT, KtNodeTypes.FLOAT_CONSTANT)
private val SIGNS = setOf(KtTokens.MINUS, KtTokens.PLUS)

/** The literal inside any parentheses and signs: `(15)` and `-((0f))` give `15` and `0f`; they change no amount. */
internal fun unwrapAmount(expression: KtExpression?): KtExpression? {
    var current = expression
    while (true) {
        current = when {
            current is KtParenthesizedExpression -> current.expression
            current is KtPrefixExpression && current.operationToken in SIGNS -> current.baseExpression
            else -> return current
        }
    }
}

/** An integer or floating-point literal, optionally signed or parenthesised: `50`, `0.5f`, `0xFF`, `-1`, `(15)`. */
internal fun isNumericLiteral(expression: KtExpression?): Boolean {
    val literal = unwrapAmount(expression)
    return literal is KtConstantExpression && literal.node.elementType in NUMERIC_CONSTANTS
}

/** A numeric literal whose value is zero in any form (`0`, `0f`, `0.00`, `0.0F`, `0x0`, `0e5`, `-0f`): neutral. */
internal fun isZeroLiteral(expression: KtExpression?): Boolean {
    if (!isNumericLiteral(expression)) return false
    val digits = significantDigits(unwrapAmount(expression)?.text.orEmpty())
    return digits.isNotEmpty() && digits.all { it == '0' }
}

/** A numeric literal that isn't zero: the raw numbers the rule flags. */
internal fun isRawNumber(expression: KtExpression?): Boolean =
    isNumericLiteral(expression) && !isZeroLiteral(expression)

/** A numeric literal's digits without separators, radix prefix, decimal point, exponent or type suffix. */
private fun significantDigits(literal: String): String {
    val text = literal.lowercase().replace("_", "")
    return when {
        text.startsWith("0x") || text.startsWith("0b") -> text.substring(2).trimEnd('u', 'l')
        else -> text.substringBefore('e').trimEnd('f', 'u', 'l').replace(".", "")
    }
}
