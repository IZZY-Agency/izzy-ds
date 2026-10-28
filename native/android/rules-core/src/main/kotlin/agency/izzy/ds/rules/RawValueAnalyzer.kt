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
import org.jetbrains.kotlin.psi.KtPackageDirective
import org.jetbrains.kotlin.psi.KtPrefixExpression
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

        file.accept(object : CodeVisitor() {
            override fun visitQualifiedExpression(expression: KtQualifiedExpression) {
                if (isRawUnit(expression) || isNamedValue(expression)) flag(expression)
                super.visitQualifiedExpression(expression)
            }

            override fun visitCallExpression(expression: KtCallExpression) {
                val name = calleeName(expression)
                when {
                    name in RAW_VALUE_CONSTRUCTORS -> flag(expression)
                    name in LITERAL_ARGUMENT_CALLS -> expression.valueArguments
                        .mapNotNull { it.getArgumentExpression() }
                        .filter(::isNumericLiteral)
                        .forEach(::flag)
                    name == "copy" && isMemberCall(expression) -> expression.valueArguments
                        .filter { it.getArgumentName()?.asName?.asString() in COPY_CHANNEL_PARAMETERS }
                        .filter { isNumericLiteral(it.getArgumentExpression()) }
                        .forEach(::flag)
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

    /** `<x>.dp`, `<x>.sp` or `<x>.em`, unless `<x>` is a neutral zero literal. */
    private fun isRawUnit(expression: KtQualifiedExpression): Boolean {
        val unit = expression.selectorExpression as? KtNameReferenceExpression ?: return false
        if (unit.getReferencedName() !in RAW_UNIT_PROPERTIES) return false
        val receiver = expression.receiverExpression
        return !(receiver is KtConstantExpression && receiver.text in NEUTRAL_UNIT_RECEIVERS)
    }

    /** `Color.Red`, `FontWeight.Bold`, `FontFamily.Monospace`: a named member of a design-value owner. */
    private fun isNamedValue(expression: KtQualifiedExpression): Boolean {
        if (expression !is KtDotQualifiedExpression) return false
        val member = expression.selectorExpression as? KtNameReferenceExpression ?: return false
        val owner = expression.receiverExpression as? KtNameReferenceExpression ?: return false
        val neutral = NAMED_VALUE_OWNERS[owner.getReferencedName()] ?: return false
        return member.getReferencedName() !in neutral
    }

    /** `durationMillis = <literal>` or `delayMillis = <literal>` directly inside a `keyframes { }` lambda. */
    private fun isKeyframesTiming(expression: KtBinaryExpression): Boolean {
        if (expression.operationToken != KtTokens.EQ) return false
        val target = expression.left as? KtNameReferenceExpression ?: return false
        if (target.getReferencedName() !in KEYFRAMES_TIMING_PROPERTIES || !isNumericLiteral(expression.right)) {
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
