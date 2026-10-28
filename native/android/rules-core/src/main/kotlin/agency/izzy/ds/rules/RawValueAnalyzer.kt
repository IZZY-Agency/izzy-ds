package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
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
import org.jetbrains.kotlin.psi.KtPrefixExpression
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtTreeVisitorVoid
import org.jetbrains.kotlin.psi.KtValueArgument
import org.jetbrains.kotlin.psi.KtValueArgumentList

/**
 * `DsRawValue`: design values written as literals or built from raw parts instead of taken from the registry.
 * Generated token files never reach it: the adapter leaves them out of detekt's `--input`.
 */
object RawValueAnalyzer {
    fun analyze(file: KtFile): List<Violation> {
        val found = mutableListOf<Violation>()
        fun flag(element: PsiElement) {
            found += Violation.at(RuleIds.RAW_VALUE, element, rawValueMessage(element.text))
        }
        val declarations by lazy { namedDeclarations(file) }

        file.accept(object : CodeVisitor() {
            override fun visitQualifiedExpression(expression: KtQualifiedExpression) {
                if (isRawUnit(expression) || isNamedValue(expression) || isRawFactoryCall(expression)) flag(expression)
                super.visitQualifiedExpression(expression)
            }

            override fun visitCallExpression(expression: KtCallExpression) {
                val name = calleeName(expression)
                when {
                    name in RAW_VALUE_CONSTRUCTORS -> flag(expression)
                    name in LITERAL_ARGUMENT_CALLS -> expression.valueArguments
                        .mapNotNull { it.getArgumentExpression() }
                        .filter(::isRawNumber)
                        .forEach(::flag)
                    name == "copy" && isMemberCall(expression) -> {
                        val receiver = (expression.parent as KtQualifiedExpression).receiverExpression
                        val colorReceiver by lazy { isColorSource(receiver, declarations, emptySet()) }
                        expression.valueArguments
                            .filterIndexed { index, argument ->
                                val parameter = argument.getArgumentName()?.asName?.asString()
                                    ?: COPY_CHANNEL_PARAMETERS.getOrNull(index)?.takeIf { colorReceiver }
                                parameter in COPY_CHANNEL_PARAMETERS && isRawNumber(argument.getArgumentExpression())
                            }
                            .forEach(::flag)
                    }
                }
                super.visitCallExpression(expression)
            }

            override fun visitBinaryExpression(expression: KtBinaryExpression) {
                val value = expression.right
                if (isKeyframesTiming(expression) && value != null) flag(value)
                super.visitBinaryExpression(expression)
            }
        })
        return found
    }

    /** `<x>.dp`, `<x>.sp` or `<x>.em`, unless `<x>` is a zero literal (`0.dp`, `0.0F.em`). */
    private fun isRawUnit(expression: KtQualifiedExpression): Boolean {
        val unit = expression.selectorExpression as? KtNameReferenceExpression ?: return false
        return unit.getReferencedName() in RAW_UNIT_PROPERTIES && !isZeroLiteral(expression.receiverExpression)
    }

    /**
     * `Color.Red`, `FontWeight.Bold`, `FontFamily.Monospace`: a named member of a design-value owner, also through
     * `Companion` or the owner's fully qualified name. `Companion` itself is never a value.
     */
    private fun isNamedValue(expression: KtQualifiedExpression): Boolean {
        if (expression !is KtDotQualifiedExpression) return false
        val member = (expression.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() ?: return false
        if (member == COMPANION) return false
        val owner = valueOwner(expression.receiverExpression) ?: return false
        return member !in NAMED_VALUE_OWNERS.getValue(owner)
    }

    /** `Color.hsv(…)`, `Color.hsl(…)`: a raw-value factory called on its owner. */
    private fun isRawFactoryCall(expression: KtQualifiedExpression): Boolean {
        if (expression !is KtDotQualifiedExpression) return false
        val call = expression.selectorExpression as? KtCallExpression ?: return false
        val owner = valueOwner(expression.receiverExpression) ?: return false
        return calleeName(call) in RAW_VALUE_FACTORIES[owner].orEmpty()
    }

    /**
     * The owner a receiver names (`Color`), written bare or fully qualified, optionally followed by `.Companion`;
     * null for anything else, such as `other.Color`.
     */
    private fun valueOwner(receiver: KtExpression): String? {
        val name = qualifiedName(receiver)?.removeSuffix(".$COMPANION") ?: return null
        val owner = name.substringAfterLast('.')
        if (owner !in NAMED_VALUE_OWNERS) return null
        return owner.takeIf { name == owner || name == "${VALUE_OWNER_PACKAGES[owner]}.$owner" }
    }

    /**
     * True when [expression] is syntactically a colour: a `Color(…)` constructor or `Color.*` member (bare, through
     * `Companion` or fully qualified), a `Ds…Color.*` token, `MaterialTheme.colorScheme.*`,
     * `LocalContentColor.current`, or a name whose every same-file declaration is a property initialised with one of
     * these (cycle-safe).
     */
    private fun isColorSource(
        expression: KtExpression?,
        declarations: Map<String, List<KtNamedDeclaration>>,
        visited: Set<String>,
    ): Boolean {
        when (expression) {
            is KtCallExpression -> return calleeName(expression) == COLOR_OWNER
            is KtNameReferenceExpression -> {
                val name = expression.getReferencedName()
                val found = declarations[name].orEmpty()
                return name !in visited && found.isNotEmpty() && found.all {
                    it is KtProperty && !it.hasDelegate() && isColorSource(it.initializer, declarations, visited + name)
                }
            }
            is KtDotQualifiedExpression -> {
                val selector = expression.selectorExpression
                if (selector is KtCallExpression && calleeName(selector) == COLOR_OWNER) {
                    return qualifiedName(expression.receiverExpression) == VALUE_OWNER_PACKAGES[COLOR_OWNER]
                }
                if (valueOwner(expression.receiverExpression) == COLOR_OWNER) return true
                val name = qualifiedName(expression) ?: return false
                return COLOR_TOKEN_OWNER.matches(name.substringBefore('.')) ||
                    COLOR_SOURCE_PREFIXES.any { name.startsWith(it) } ||
                    name in COLOR_SOURCE_NAMES
            }
            else -> return false
        }
    }

    /** Every named declaration in [file], by name, for resolving a receiver by its same-file declarations. */
    private fun namedDeclarations(file: KtFile): Map<String, List<KtNamedDeclaration>> {
        val byName = mutableMapOf<String, MutableList<KtNamedDeclaration>>()
        file.accept(object : CodeVisitor() {
            override fun visitNamedDeclaration(declaration: KtNamedDeclaration) {
                declaration.name?.let { byName.getOrPut(it) { mutableListOf() } += declaration }
                super.visitNamedDeclaration(declaration)
            }
        })
        return byName
    }

    /** `durationMillis = <literal>` or `delayMillis = <literal>` directly inside a `keyframes { }` lambda. */
    private fun isKeyframesTiming(expression: KtBinaryExpression): Boolean {
        if (expression.operationToken != KtTokens.EQ) return false
        val target = expression.left as? KtNameReferenceExpression ?: return false
        if (target.getReferencedName() !in KEYFRAMES_TIMING_PROPERTIES || !isRawNumber(expression.right)) {
            return false
        }
        val lambda = generateSequence(expression.parent) { it.parent }.firstOrNull { it is KtLambdaExpression }
        return lambda is KtLambdaExpression && calleeName(lambdaOwner(lambda)) == KEYFRAMES_CALL
    }

    /** The call a lambda is an argument of: `keyframes { … }` or `keyframes({ … })`. */
    private fun lambdaOwner(lambda: KtLambdaExpression): KtCallExpression? {
        val argument = lambda.parent as? KtValueArgument ?: return null
        val owner = argument.parent
        return (if (owner is KtValueArgumentList) owner.parent else owner) as? KtCallExpression
    }
}

/**
 * Visits a file's code in document order, skipping its package directive and imports: those name packages and
 * declarations (`import androidx.compose.ui.unit.dp`) and use no value.
 */
internal abstract class CodeVisitor : KtTreeVisitorVoid() {
    override fun visitPackageDirective(directive: KtPackageDirective) = Unit
    override fun visitImportList(importList: KtImportList) = Unit
}

/** The simple name a call is made by (`Color` in `Color(…)` and in `a.b.Color(…)`), or null for other callees. */
internal fun calleeName(call: KtCallExpression?): String? =
    (call?.calleeExpression as? KtNameReferenceExpression)?.getReferencedName()

/** The dotted name an expression spells (`androidx.compose.ui.graphics.Color`), unquoted; null for anything else. */
internal fun qualifiedName(expression: KtExpression?): String? = when (expression) {
    is KtNameReferenceExpression -> expression.getReferencedName()
    is KtDotQualifiedExpression -> {
        val selector = expression.selectorExpression as? KtNameReferenceExpression
        val receiver = qualifiedName(expression.receiverExpression)
        if (selector == null || receiver == null) null else "$receiver.${selector.getReferencedName()}"
    }
    else -> null
}

/** True when [call] is the selector of a qualified expression: `c.copy(…)`, not a bare `copy(…)`. */
internal fun isMemberCall(call: KtCallExpression): Boolean =
    (call.parent as? KtQualifiedExpression)?.selectorExpression == call

private val NUMERIC_CONSTANTS = setOf(KtNodeTypes.INTEGER_CONSTANT, KtNodeTypes.FLOAT_CONSTANT)
private val SIGNS = setOf(KtTokens.MINUS, KtTokens.PLUS)

/** An integer or floating-point literal, optionally signed: `50`, `0.5f`, `0xFF`, `-1`. */
internal fun isNumericLiteral(expression: KtExpression?): Boolean = when (expression) {
    is KtConstantExpression -> expression.node.elementType in NUMERIC_CONSTANTS
    is KtPrefixExpression -> expression.operationToken in SIGNS && isNumericLiteral(expression.baseExpression)
    else -> false
}

/** A numeric literal whose value is zero in any form (`0`, `0f`, `0.00`, `0.0F`, `0x0`, `0e5`, `-0f`): neutral. */
internal fun isZeroLiteral(expression: KtExpression?): Boolean = when (expression) {
    is KtConstantExpression -> isNumericLiteral(expression) && significantDigits(expression.text).let {
        it.isNotEmpty() && it.all { digit -> digit == '0' }
    }
    is KtPrefixExpression -> expression.operationToken in SIGNS && isZeroLiteral(expression.baseExpression)
    else -> false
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
