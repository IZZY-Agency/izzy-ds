package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclarationEntry
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtWhenExpression

/**
 * What a judged value sets, which decides what may stand there besides a token. [insets]: a system inset, an amount
 * known only at run time. [pixels]: a number of pixels, which a token becomes through `toPx()`.
 */
internal enum class Position(val insets: Boolean, val pixels: Boolean) {
    PLAIN(insets = false, pixels = false),

    /** A distance or a size in the layout. */
    SPACING(insets = true, pixels = false),

    /** The width of a drawn stroke, which may also be a share of the drawing's own size. */
    STROKE(insets = false, pixels = true),

    /** A side of a `WindowInsets` the app builds: a `Dp`, or pixels. */
    INSET(insets = true, pixels = true),
}

/** A value in pixels that both rules judge, with the name its message uses (positional: the call's name as written). */
internal class PixelSite(val value: KtExpression, val label: String, val position: Position)

/**
 * The bare pixel amounts `DsTokenUse` and `DsRawValue` judge together: one list of the sites, and one reading of what
 * is written there, so each amount is reported by exactly one of the two. [isToken] tells a registry token; the raw
 * rule, which has no registry, passes none: a token there only matters under `toPx()`, which both see.
 */
internal class PixelAmounts(
    private val names: Names,
    private val insets: Insets,
    private val isToken: (KtExpression) -> Boolean = { false },
) {
    /**
     * The width of a `Stroke(…)`, the `strokeWidth` of `drawLine` and `drawPoints` (the only calls of `DrawScope` that
     * take one), and every side of a `WindowInsets(…)`; empty for any other [call].
     */
    fun sites(call: KtCallExpression): List<PixelSite> {
        val callee = names.callee(call) ?: return emptyList()
        val written = calleeName(call) ?: return emptyList()
        return when {
            callee.simpleName == DRAW_STROKE && names.isImported(callee, DRAW_STYLE_PACKAGE, DRAW_STROKE) ->
                listOfNotNull(argument(call, 0, STROKE_WIDTH_PROPERTY)).map { PixelSite(it.first, it.second ?: written, Position.STROKE) }
            callee.simpleName == WINDOW_INSETS && names.isImported(callee, WINDOW_INSETS_PACKAGE, WINDOW_INSETS) ->
                call.valueArguments.mapNotNull { argument ->
                    val label = argument.getArgumentName()?.asName?.asString() ?: written
                    argument.getArgumentExpression()?.let { PixelSite(it, label, Position.INSET) }
                }
            callee.simpleName in STROKE_DRAW_CALLS && isDrawCall(call, callee) ->
                listOfNotNull(argument(call, STROKE_WIDTH_INDEX.takeIf { hasDrawArguments(call) }, STROKE_WIDTH))
                    .map { PixelSite(it.first, it.second ?: written, Position.STROKE) }
            else -> emptyList()
        }
    }

    /** The argument of [call] under [name], else the unnamed one at [index]; with its name if it is written. */
    private fun argument(call: KtCallExpression, index: Int?, name: String): Pair<KtExpression, String?>? {
        val named = call.valueArguments.firstOrNull { it.getArgumentName()?.asName?.asString() == name }
        val found = named ?: index?.let(call.valueArguments::getOrNull)?.takeIf { it.getArgumentName() == null }
        return found?.getArgumentExpression()?.let { it to name.takeIf { named != null } }
    }

    /** `drawLine(…)`, a member: no import, no type or package before it, and no function of the file has its name. */
    private fun isDrawCall(call: KtCallExpression, callee: Callee): Boolean =
        !callee.exact && (callee.receiver == null || callee.receiver == Path.Value) && !names.isDeclared(calleeName(call))

    /**
     * True when the unnamed arguments of a draw call are `DrawScope`'s, whose fourth is the width. Others of the name
     * take coordinates there (`nativeCanvas.drawLine(x0, y0, x1, y1, paint)`), so a line's end must be seen to be an
     * `Offset`, and the second argument of `drawPoints` a `PointMode`.
     */
    private fun hasDrawArguments(call: KtCallExpression): Boolean {
        val second = call.valueArguments.getOrNull(1)?.getArgumentExpression()
        if (calleeName(call) == DRAW_POINTS) return isStaticOf(second, POINT_MODE)
        return isOffset(second) || isOffset(call.valueArguments.getOrNull(2)?.getArgumentExpression())
    }

    private fun isOffset(value: KtExpression?): Boolean {
        var current = unwrap(value)
        val seen = HashSet<KtNamedDeclaration>()
        while (current is KtNameReferenceExpression) {
            val binding = names.binding(current.getReferencedName(), current) as? KtCallableDeclaration
                ?: return current.getReferencedName() == DRAW_CENTER && isGeometry(current)
            if (typeName(binding) == OFFSET.second) return true
            current = unwrap((binding as? KtProperty)?.initializer.takeIf { seen.add(binding) })
        }
        return names.calleeOf(current)?.isTopLevel(OFFSET) == true || isStaticOf(current, OFFSET)
    }

    /** `PointMode.Lines`, `Offset.Zero`: a member of the type [owner], as (package, name). */
    private fun isStaticOf(value: KtExpression?, owner: Pair<String, String>): Boolean =
        (names.path(unwrap(value)) as? Path.Static)?.startsWith(owner.first, owner.second) == true

    /** The simple name of a declared type as written, without `?`. */
    private fun typeName(declaration: KtCallableDeclaration): String? =
        declaration.typeReference?.text?.removeSuffix("?")?.substringAfterLast('.')

    /**
     * The amounts a pixel [value] is made of, each to be judged in its place; null when [value] is no such expression:
     * - `x.toPx()`, `x.toPx().roundToInt()`: `x`;
     * - `with(density) { … }`, `density.run { … }`: the result;
     * - `maxOf(a, b)`, `a.coerceAtLeast(b)`, `ceil(a)`, `Size(a, b)`: every operand;
     * - a product or a quotient, for a stroke alone: the operands that hold the drawing's geometry or a token. The
     *   others are factors, which are no amounts. A calculation without either is opaque.
     */
    fun parts(value: KtExpression?, position: Position): List<KtExpression?>? {
        if (!position.pixels || value == null) return null
        convertedValue(value, PIXEL_CONVERSIONS)?.let { return listOf(it) }
        (callOf(value)?.let(insets::scopeResult))?.let { return listOf(it) }
        mathOperands(value)?.let { return it }
        return if (position == Position.STROKE) factors(value)?.filter(::isGrounded)?.ifEmpty { null } else null
    }

    /** `x` in `x.toPx()`, for a call without arguments named one of [conversions]. */
    private fun convertedValue(value: KtExpression, conversions: Set<String>): KtExpression? {
        val call = (value as? KtQualifiedExpression)?.selectorExpression as? KtCallExpression ?: return null
        return value.receiverExpression.takeIf { call.valueArguments.isEmpty() && calleeName(call) in conversions }
    }

    private fun mathOperands(value: KtExpression): List<KtExpression?>? {
        val call = callOf(value) ?: return null
        val callee = names.callee(call) ?: return null
        val name = callee.simpleName
        if (names.isDeclared(calleeName(call)) || call.valueArguments.any { it.getSpreadElement() != null }) return null
        val operands = call.valueArguments.map { it.getArgumentExpression() }
        if (isMemberCall(call) && callee.receiver?.let { it is Path.Static && it.isPackage } != true) {
            val clamps = DP_CLAMPS[name] == operands.size && CLAMP_PACKAGES.any { callee.names(it, name) }
            return if (clamps) operands + (value as KtQualifiedExpression).receiverExpression else null
        }
        if (callee.isTopLevel(LERP)) return operands.dropLast(1).ifEmpty { null } // the last is the fraction
        val known = PIXEL_FUNCTIONS[name].orEmpty().any { callee.isTopLevel(it to name) }
        return operands.takeIf { known && it.isNotEmpty() }
    }

    /** What a product multiplies and a quotient divides, through nested ones; null when [value] is neither. */
    private fun factors(value: KtExpression): List<KtExpression>? {
        if (value !is KtBinaryExpression || value.operationToken !in PRODUCTS) return null
        val factors = ArrayList<KtExpression>()
        val pending = ArrayList<KtExpression?>().apply { add(value) }
        while (pending.isNotEmpty()) {
            val written = pending.removeAt(pending.lastIndex) ?: continue
            val factor = unwrap(written)
            if (factor is KtBinaryExpression && factor.operationToken in PRODUCTS) {
                pending.add(factor.left)
                if (factor.operationToken == KtTokens.MUL) pending.add(factor.right)
            } else {
                factors.add(written)
            }
        }
        return factors
    }

    private val grounded = HashMap<KtExpression, Boolean>()

    /**
     * True when [start] holds an amount a stroke may be a share of: the drawing's geometry, a token, or anything that
     * goes through `toPx()` (which is judged in its place), through the `val`s, branches and sums on the way.
     */
    private fun isGrounded(start: KtExpression): Boolean {
        // Each value seen, with the one it was reached from: all of those hold what it holds, so each is walked once.
        val reachedFrom = HashMap<KtExpression, KtExpression?>()
        val pending = ArrayList<Pair<KtExpression?, KtExpression?>>().apply { add(start to null) }
        while (pending.isNotEmpty()) {
            val (written, from) = pending.removeAt(pending.lastIndex)
            val value = unwrap(written) ?: continue
            if (grounded[value] == false || value in reachedFrom) continue
            reachedFrom[value] = from
            if (grounded[value] == true || isGeometry(value) || isToken(value) || convertedValue(value, TO_PIXELS) != null) {
                generateSequence(value) { reachedFrom[it] }.forEach { grounded[it] = true }
                return true
            }
            sources(value).forEach { pending.add(it to value) }
        }
        reachedFrom.keys.forEach { grounded[it] = false }
        return false
    }

    private fun sources(value: KtExpression): List<KtExpression?> = when {
        value is KtIfExpression -> listOf(value.then, value.`else`)
        value is KtWhenExpression -> value.entries.map { it.expression }
        value is KtBlockExpression -> listOf(value.statements.lastOrNull())
        value is KtBinaryExpression -> factors(value) ?: listOf(value.left, value.right).takeIf { value.operationToken in READ_THROUGH }.orEmpty()
        else -> parts(value, Position.INSET) ?: names.rememberedResult(callOf(value))?.let(::listOf) ?: held(value)
    }

    /**
     * What the `val` holds that a read starts at: `radius`, `box.width`, and `val (w, h) = size`. A read of one member
     * gives all of it: which argument of `Size(a, b)` a member is, is not told apart.
     */
    fun held(read: KtExpression): List<KtExpression?> {
        var root: KtExpression? = read
        while (root is KtQualifiedExpression) root = root.receiverExpression
        val binding = (root as? KtNameReferenceExpression)?.let { names.binding(it.getReferencedName(), it) }
        if (binding is KtDestructuringDeclarationEntry) return listOf((binding.parent as? KtDestructuringDeclaration)?.initializer)
        return names.propertiesOf(read).plus(listOfNotNull(binding as? KtProperty)).filter { !it.isVar }.map(names::contentOf)
    }

    /**
     * True for a read of the drawing's own size: `size.minDimension`, `center.x`, `drawContext.size.width`, bare, on
     * `this` or on a parameter declared as a `DrawScope`. A `size` that the file declares where it is read, or imports,
     * is another one. One that comes from elsewhere is not seen: an inherited `size`, or that of a `with(list) { … }`.
     */
    fun isGeometry(value: KtExpression?): Boolean {
        val segments = ArrayList<String>()
        var root = unwrap(value)
        while (root is KtQualifiedExpression) {
            val selector = root.selectorExpression
            val call = selector as? KtCallExpression
            if (call != null && call.valueArguments.isNotEmpty()) return false
            segments.add(calleeName(call) ?: (selector as? KtNameReferenceExpression)?.getReferencedName() ?: return false)
            root = unwrap(root.receiverExpression)
        }
        segments.reverse()
        when (root) {
            is KtThisExpression -> if (segments.isEmpty() || isMember(segments.first(), root)) return false
            is KtNameReferenceExpression -> {
                val name = root.getReferencedName()
                val binding = names.binding(name, root)
                if (binding == null && names.imports[name] == null) segments.add(0, name)
                else if (binding !is KtParameter || typeName(binding) !in DRAW_SCOPE_TYPES) return false
            }
            else -> return false
        }
        val first = segments.firstOrNull()
        return first in DRAW_GEOMETRY || (first == DRAW_CONTEXT && segments.getOrNull(1) == DRAW_SIZE)
    }

    /** True when `this.name` at [at] can be a property of a class of the file, not a local or a plain parameter. */
    private fun isMember(name: String, at: PsiElement): Boolean = when (val binding = names.binding(name, at)) {
        is KtProperty -> !binding.isLocal
        is KtParameter -> binding.hasValOrVar()
        else -> false
    }

    private companion object {
        val PRODUCTS = setOf(KtTokens.MUL, KtTokens.DIV)
    }
}
