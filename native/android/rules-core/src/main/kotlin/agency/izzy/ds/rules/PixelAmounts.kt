package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtDestructuringDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclarationEntry
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFunctionLiteral
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtParenthesizedExpression
import org.jetbrains.kotlin.psi.KtPrimaryConstructor
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtPropertyAccessor
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtTypeReference
import org.jetbrains.kotlin.psi.KtWhenExpression
import org.jetbrains.kotlin.psi.ValueArgument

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

/** A value in pixels that both rules judge, with the name its message uses (positional: the inset's side, else the call's name as written). */
internal class PixelSite(val value: KtExpression, val label: String, val position: Position)

/**
 * The bare pixel amounts `DsTokenUse` and `DsRawValue` judge together: one list of the sites, and one reading of what
 * is written there, so each amount is reported by exactly one of the two. [isToken] tells a registry token; the raw
 * rule, which has no registry, goes by the name of its owner.
 */
internal class PixelAmounts(
    private val names: Names,
    private val insets: Insets,
    private val isToken: (KtExpression) -> Boolean = names::looksLikeToken,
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
                call.valueArguments.mapIndexedNotNull { index, argument ->
                    val label = argument.getArgumentName()?.asName?.asString() ?: INSET_SIDES.getOrNull(index) ?: written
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
        !callee.exact && (callee.receiver == null || callee.receiver == Path.Value) && names.rivals(call).isEmpty()

    /**
     * True when the unnamed arguments of a draw call are `DrawScope`'s, whose fourth is the width. Others of the name
     * take coordinates there (`nativeCanvas.drawLine(x0, y0, x1, y1, paint)`), so a line's end must be seen to be an
     * `Offset`, and the second argument of `drawPoints` a `PointMode`.
     */
    private fun hasDrawArguments(call: KtCallExpression): Boolean {
        val second = call.valueArguments.getOrNull(1)?.getArgumentExpression()
        if (calleeName(call) == DRAW_POINTS) return isPointMode(second)
        return isOffset(second) || isOffset(call.valueArguments.getOrNull(2)?.getArgumentExpression())
    }

    private fun isOffset(value: KtExpression?): Boolean {
        val end = originOf(value, OFFSET) ?: return true
        if (end is KtNameReferenceExpression && end.getReferencedName() == DRAW_CENTER && isGeometry(end)) return true
        return names.calleeOf(end)?.isTopLevel(OFFSET) == true || isStaticOf(end, OFFSET)
    }

    private fun isPointMode(value: KtExpression?): Boolean =
        value != null && originOf(value, POINT_MODE).let { it == null || isStaticOf(it, POINT_MODE) }

    /** Where the names [value] goes through end, or null as soon as one of them is declared with the type [type]. */
    private fun originOf(value: KtExpression?, type: Pair<String, String>): KtExpression? {
        var current = unwrap(value)
        val seen = HashSet<KtNamedDeclaration>()
        while (current is KtNameReferenceExpression) {
            val binding = names.binding(current.getReferencedName(), current) as? KtCallableDeclaration ?: break
            if (typeName(binding.typeReference) == type.second) return null
            current = unwrap((binding as? KtProperty)?.initializer.takeIf { seen.add(binding) } ?: break)
        }
        return current ?: value
    }

    /** `PointMode.Lines`, `Offset.Zero`: a member of the type [owner], as (package, name). */
    private fun isStaticOf(value: KtExpression?, owner: Pair<String, String>): Boolean =
        (names.path(unwrap(value)) as? Path.Static)?.startsWith(owner.first, owner.second) == true

    /** The simple name of a type as written, without `?` and type arguments. */
    private fun typeName(type: KtTypeReference?): String? =
        type?.text?.removeSuffix("?")?.substringBefore('<')?.substringAfterLast('.')

    /**
     * The amounts a pixel [value] is made of, each to be judged in its place; null when [value] is no such expression:
     * - `x.toPx()`, `x.toPx().roundToInt()`: `x`;
     * - `box.width`, for a `val box = Size(a, b)` of the file: `a`;
     * - `with(density) { … }`, `density.run { … }`, `let` and `run` on the drawing's size, `let` on a runtime value: the result;
     * - `maxOf(a, b)`, `a.coerceAtLeast(b)`, `ceil(a)`, `Size(a, b)`: every operand;
     * - a product or a quotient, for a stroke alone: its [amounts]. The others are factors, which are no amounts. A
     *   calculation without an amount is an unknown value.
     */
    fun parts(value: KtExpression?, position: Position): List<KtExpression?>? {
        if (!position.pixels || value == null) return null
        convertedValue(value, PIXEL_CONVERSIONS)?.let { return listOf(it) }
        component(value, position)?.let { return it }
        scopeResult(value)?.let { return listOf(it) }
        mathOperands(value)?.let { return if (position == Position.STROKE) withoutFloor(value, it) else it }
        if (position != Position.STROKE) return null
        return factors(value)?.let(::amounts)?.ifEmpty { null }
    }

    /**
     * True for a [value] that is not followed although the file shows some of what it is made of, so an amount in there
     * is no amount of [value]'s: `let` and `run` on anything [scopeResult] does not read, what they read of that
     * size besides its known members, and a component of a `Size(…)` or an `Offset(…)` under an operation.
     */
    fun isOpaque(value: KtExpression?, position: Position): Boolean {
        if (!position.pixels || value == null) return false
        if (scopeCall(value) != null) return scopeResult(value) == null
        val (whole, _) = selection(value) ?: return false
        return (built.from(whole) && sizeSources(whole) == null) || (isOfDrawing(value) && !isGeometry(value))
    }

    /**
     * The [factors] that are amounts of a stroke: those that hold the drawing's geometry or a token; without one, the
     * runtime values, which pass alone; without a bare one of these, the sums that hold one (`(line + 2f) * 0.5f`). A
     * density only converts what it multiplies, so beside one every bare number is an amount: `2f * density`.
     */
    private fun amounts(factors: List<KtExpression>): List<KtExpression> {
        val converted = factors.filterNot { isDensity(unwrap(it)) || isDensity(tip(it)) }
        val known = converted.filter(grounded::from)
            .ifEmpty { converted.filter { isRuntime(unwrap(it)) || isRuntime(tip(it)) } }
            .ifEmpty { converted.filter(runtime::from) }
        if (converted.size == factors.size) return known
        return (converted.filter { isNumericLiteral(tip(it)) } + known).ifEmpty { converted }
    }

    /**
     * `density.density`, `LocalDensity.current.fontScale`, or a bare one of a `Density`. On a value the file declares
     * with another type the name is a property like any other.
     */
    private fun isDensity(value: KtExpression?): Boolean {
        if (value is KtNameReferenceExpression) {
            val name = value.getReferencedName()
            return name in DENSITY_MEMBERS && names.binding(name, value) == null && names.imports[name] == null
        }
        val member = ((value as? KtQualifiedExpression)?.selectorExpression as? KtNameReferenceExpression)?.getReferencedName()
        return member in DENSITY_MEMBERS &&
            subjectType((value as KtQualifiedExpression).receiverExpression).let { it == null || it in DENSITY_TYPES }
    }

    /** [value]'s call when it is Kotlin's `x.let { … }` or `x.run { … }`. */
    private fun scopeCall(value: KtExpression): KtCallExpression? =
        ((value as? KtQualifiedExpression)?.selectorExpression as? KtCallExpression)?.takeIf { letSubject(it) != null || runSubject(it) != null }

    /**
     * The result of `with(density) { … }`, of `run` on a density, of `let` and `run` on the drawing's size, and of `let` on
     * a runtime value, whose `it` is one too; null for any other call.
     */
    private fun scopeResult(value: KtExpression): KtExpression? {
        val call = scopeCall(value) ?: return callOf(value)?.let(insets::scopeResult)
        val run = runSubject(call)
        val subject = run ?: letSubject(call)
        val followed = isDrawingSize(subject) || (if (run != null) isDensityScope(run) else isRuntime(unwrap(subject)))
        if (!followed) return null
        return (call.valueArguments.single().getArgumentExpression() as? KtLambdaExpression)?.let(names::onlyResult)
    }

    private fun isDrawingSize(value: KtExpression?): Boolean = isGeometry(value) || isGeometry(tip(value))

    /** `LocalDensity.current`, a value declared as a `Density` or a `DrawScope`, or an unbound `density`. */
    private fun isDensityScope(subject: KtExpression): Boolean {
        val value = unwrap(subject)
        return subjectType(value) in DENSITY_TYPES || (names.path(tip(value)) as? Path.Static)?.startsWith(LOCAL_DENSITY.first, LOCAL_DENSITY.second) == true ||
            (value is KtNameReferenceExpression && value.getReferencedName() in DENSITY_MEMBERS && names.declared(value.getReferencedName(), value).isEmpty())
    }

    /** `x` in Kotlin's `x.run { … }`. */
    private fun runSubject(call: KtCallExpression): KtExpression? {
        if (!isMemberCall(call) || call.valueArguments.size != 1 || names.rivals(call).isNotEmpty()) return null
        return (call.parent as KtQualifiedExpression).receiverExpression.takeIf { names.callee(call)?.names(KOTLIN, RUN) == true }
    }

    /** `x` in Kotlin's `x.let { … }`. */
    private fun letSubject(call: KtCallExpression): KtExpression? {
        if (!isMemberCall(call) || call.valueArguments.size != 1 || names.rivals(call).isNotEmpty()) return null
        val isLet = names.callee(call)?.names(KOTLIN, LET) == true
        return (call.parent as KtQualifiedExpression).receiverExpression.takeIf { isLet }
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
        if (names.rivals(call).isNotEmpty() || call.valueArguments.any { it.getSpreadElement() != null }) return null
        val operands = call.valueArguments.map { it.getArgumentExpression() }
        if (isMemberCall(call) && callee.receiver?.let { it is Path.Static && it.isPackage } != true) {
            val clamps = DP_CLAMPS[name] == operands.size && CLAMP_PACKAGES.any { callee.names(it, name) }
            return if (clamps) operands + (value as KtQualifiedExpression).receiverExpression else null
        }
        if (callee.isTopLevel(LERP)) {
            return call.valueArguments.filterIndexed { index, argument -> !isParameter(index, argument, LERP_FRACTION) }
                .map { it.getArgumentExpression() }.ifEmpty { null }
        }
        val known = PIXEL_FUNCTIONS[name].orEmpty().any { callee.isTopLevel(it to name) }
        return operands.takeIf { known && it.isNotEmpty() }
    }

    private fun isParameter(index: Int, argument: ValueArgument, parameter: Pair<Int, String>): Boolean {
        val name = argument.getArgumentName()?.asName?.asString()
        return if (name != null) name == parameter.second else index == parameter.first
    }

    /** The [operands] of [value] without a lower bound of one pixel, which keeps a line visible and is no amount. */
    private fun withoutFloor(value: KtExpression, operands: List<KtExpression?>): List<KtExpression?> {
        val call = callOf(value) ?: return operands
        val function = names.callee(call)?.simpleName
        if (function !in FLOORS) return operands
        val bound = FLOORS[function]
        val floors = call.valueArguments.filterIndexed { index, argument -> bound == null || isParameter(index, argument, bound) }
            .mapNotNull { it.getArgumentExpression() }.filter(::isOne)
        return operands.filter { it !in floors }.takeIf { rest -> rest.any { !isNumericLiteral(it) } } ?: operands
    }

    /** `1f`, written in its place; a sign makes it another number. */
    private fun isOne(value: KtExpression): Boolean {
        var number: KtExpression? = value
        while (number is KtParenthesizedExpression) number = number.expression
        return number is KtConstantExpression && isNumericLiteral(number) && number.text.trimEnd('f', 'F', 'L').toDoubleOrNull() == 1.0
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

    /**
     * Whether a value holds an amount a stroke may be a share of: the drawing's geometry, a token, or anything that
     * goes through `toPx()` or is a component of a size of the file (which are judged in their place).
     */
    private val grounded = Reach(::sources) { value ->
        if (convertedValue(value, PIXEL_CONVERSIONS) != null) convertedValue(value, TO_PIXELS) != null
        else isGeometry(value) || isToken(value) || selection(value)?.let { (whole, _) -> built.from(whole) } == true
    }

    /** Whether a value holds one known only at run time. A sum with `1f` is a fraction (`1f - progress`), no amount. */
    private val runtime = Reach(
        { value -> if (value is KtBinaryExpression && (isOneOrNull(value.left) || isOneOrNull(value.right))) emptyList() else sources(value) },
        ::isRuntime,
    )

    private fun isOneOrNull(value: KtExpression?): Boolean = value != null && isOne(value)

    /** Whether a value holds a `Size(…)` or an `Offset(…)` the file builds. */
    private val built = Reach(::sources) { componentsOf(it) != null }

    private fun sources(value: KtExpression): List<KtExpression?> = when {
        value is KtIfExpression -> listOf(value.then, value.`else`)
        value is KtWhenExpression -> value.entries.map { it.expression }
        value is KtBlockExpression -> listOf(value.statements.lastOrNull())
        value is KtBinaryExpression -> factors(value) ?: listOf(value.left, value.right).takeIf { value.operationToken in READ_THROUGH }.orEmpty()
        else -> convertedValue(value, PIXEL_CONVERSIONS)?.let(::listOf) ?: scopeResult(value)?.let(::listOf)
            ?: scopeCall(value)?.let { emptyList() } ?: mathOperands(value) ?: names.rememberedResult(callOf(value))?.let(::listOf) ?: held(value)
    }

    /**
     * A value that passes alone because it is known only at run time: a parameter or `it`, `this` in an extension, a
     * CompositionLocal or a component's default, or a property of one.
     */
    private fun isRuntime(value: KtExpression?): Boolean {
        var root = value
        while (root is KtQualifiedExpression) {
            if (root.selectorExpression !is KtNameReferenceExpression) return false
            root = root.receiverExpression
        }
        if (root is KtThisExpression) {
            return root !== value && root.getLabelName() == null && names.isInExtension(root)
        }
        val name = (root as? KtNameReferenceExpression)?.getReferencedName() ?: return false
        val binding = names.binding(name, root)
        if (binding is KtParameter) return true
        if (binding is KtDestructuringDeclarationEntry) return binding.parent.parent is KtParameter
        if (isReceiverSize(root)) return true
        if (binding != null || names.declared(name, root).isNotEmpty()) return false
        if (name == IMPLICIT_LAMBDA_PARAMETER && names.imports[name] == null) return true
        val path = (names.path(value) as? Path.Static)?.name?.split('.') ?: return false
        return path.dropLast(1).any { DEFAULTS_OWNER.matches(it) } ||
            path.zipWithNext().any { (owner, member) -> COMPOSITION_LOCAL.matches(owner) && member == COMPOSITION_LOCAL_VALUE }
    }

    /**
     * True for a read of the `size` that the written receiver of an extension has (`fun LayoutCoordinates.ring()`): a
     * runtime value, as it is on `this`. Another bare name can be a declaration of another file.
     */
    fun isReceiverRead(value: KtExpression?): Boolean {
        var root = value
        while (root is KtQualifiedExpression) {
            if (root.selectorExpression !is KtNameReferenceExpression) return false
            root = root.receiverExpression
        }
        return root is KtNameReferenceExpression && isReceiverSize(root)
    }

    private fun isReceiverSize(root: KtNameReferenceExpression): Boolean {
        val name = root.getReferencedName()
        if (name !in DRAW_GEOMETRY || names.binding(name, root) != null || names.imports[name] != null) return false
        return names.isInExtension(root) && names.enclosingLambdas(root).all { (lambda) -> hasNoReceiver(names.ownerOf(lambda)) } &&
            !isDrawings(name, root)
    }

    private val tips = HashMap<KtExpression, KtExpression>()

    /** Where [start] ends when each step names or remembers exactly one value: `end` in `val a = end; val b = a`. */
    private fun tip(start: KtExpression?): KtExpression? {
        var current = unwrap(start) ?: return null
        val path = LinkedHashSet<KtExpression>()
        while (path.add(current)) {
            val known = tips[current]
            if (known != null) {
                current = known
                break
            }
            current = unwrap(names.choices(current)?.singleOrNull()) ?: break
        }
        path.forEach { tips[it] = current }
        return current
    }

    /** What is read of a size or a point: [value]'s receiver, and its member or the place it has in a destructuring. */
    private fun selection(value: KtExpression): Pair<KtExpression?, Any?>? {
        if (value is KtQualifiedExpression) {
            val selector = value.selectorExpression
            val call = selector as? KtCallExpression
            if (call != null && (call.valueArguments.isNotEmpty() || calleeName(call) in PIXEL_CONVERSIONS)) return null
            return value.receiverExpression to (selector as? KtNameReferenceExpression)?.getReferencedName()
        }
        val entry = (value as? KtNameReferenceExpression)?.let { names.binding(it.getReferencedName(), it) } as? KtDestructuringDeclarationEntry
        val declaration = entry?.parent as? KtDestructuringDeclaration ?: return null
        return declaration.initializer?.let { it to declaration.entries.indexOf(entry) }
    }

    /** The names of the components of `Size(…)` or `Offset(…)`, Compose's; null for any other [value]. */
    private fun componentsOf(value: KtExpression?): List<String>? {
        val call = callOf(value) ?: return null
        val callee = names.callee(call) ?: return null
        return COMPONENTS[callee.simpleName]?.takeIf {
            callee.isTopLevel(GEOMETRY_PACKAGE to callee.simpleName) && names.rivals(call).isEmpty()
        }
    }

    /**
     * The component [value] reads of a size or a point the file builds, wherever it can come from: `a` for the `width`
     * of `Size(a, b)`. Where it cannot be told which one it is (`box.minDimension`) a stroke's width has no part to
     * judge: a number of the other component would be no amount of its own. Null when the file builds none, or one
     * under an operation ([isOpaque]).
     */
    private fun component(value: KtExpression, position: Position): List<KtExpression?>? {
        val (whole, member) = selection(value) ?: return null
        if (!built.from(whole)) return null
        val found = ArrayList<KtExpression?>()
        for (source in sizeSources(whole) ?: return null) {
            val components = componentsOf(source)
            if (components == null) {
                found.add(source)
                continue
            }
            val index = if (member is Int) member else components.indexOf(member)
            val argument = components.getOrNull(index)?.let { argument(callOf(source)!!, index, it)?.first }
            if (argument != null) found.add(argument) else if (position != Position.STROKE) return null
        }
        return found
    }

    /**
     * What a size or a point can be, through `val`s and branches: the constructors of the file, and what holds none.
     * Null when a constructor is under an operation (`Size(a, b) * 2f`).
     */
    private fun sizeSources(whole: KtExpression?): List<KtExpression>? {
        val found = ArrayList<KtExpression>()
        val pending = ArrayList<KtExpression?>().apply { add(whole) }
        val seen = HashSet<KtExpression>()
        while (pending.isNotEmpty()) {
            val source = tip(pending.removeAt(pending.lastIndex)) ?: continue
            if (!seen.add(source)) continue
            val choices = if (componentsOf(source) == null) names.choices(source) else null
            when {
                choices != null -> pending.addAll(choices)
                componentsOf(source) != null || !built.from(source) -> found.add(source)
                else -> return null
            }
        }
        return found
    }

    /** What the `val` holds that a read starts at, all of it: `radius`, `box.width`, and `val (w, h) = size`. */
    fun held(read: KtExpression): List<KtExpression?> {
        var root: KtExpression? = read
        while (root is KtQualifiedExpression) root = root.receiverExpression
        val binding = (root as? KtNameReferenceExpression)?.let { names.binding(it.getReferencedName(), it) }
        if (binding is KtDestructuringDeclarationEntry) return listOf((binding.parent as? KtDestructuringDeclaration)?.initializer)
        return names.propertiesOf(read).plus(listOfNotNull(binding as? KtProperty)).filter { !it.isVar }.map(names::contentOf)
    }

    /**
     * True for a read of the drawing's own size: `size.minDimension`, `center.x`, `drawContext.size.width`, bare, on
     * `this` or on a parameter declared as a `DrawScope`, and what `size.let { … }` and `size.run { … }` read of it.
     * Whose `size` a bare one is, [isDrawings] tells.
     */
    fun isGeometry(value: KtExpression?): Boolean {
        val segments = ArrayList<String>()
        var root = unwrap(value)
        var calls = false
        while (root is KtQualifiedExpression) {
            val selector = root.selectorExpression
            val call = selector as? KtCallExpression
            if (call != null && call.valueArguments.isNotEmpty()) return false
            calls = calls || call != null
            segments.add(calleeName(call) ?: (selector as? KtNameReferenceExpression)?.getReferencedName() ?: return false)
            root = unwrap(root.receiverExpression)
        }
        segments.reverse()
        if (root is KtThisExpression || root is KtNameReferenceExpression) {
            if (isDrawingSize(subjectOf(root))) return !calls && segments.all { it in GEOMETRY_MEMBERS }
        }
        val isOwn = when (root) {
            is KtThisExpression -> isDrawings(segments.firstOrNull() ?: return false, root)
            is KtNameReferenceExpression -> {
                val binding = names.binding(root.getReferencedName(), root)
                if (binding is KtParameter && typeName(binding.typeReference) in DRAW_SCOPE_TYPES) true
                else {
                    segments.add(0, root.getReferencedName())
                    segments.first() in DRAW_MEMBERS && isDrawings(segments.first(), root)
                }
            }
            else -> false
        }
        val first = segments.firstOrNull()
        return isOwn && (first in DRAW_GEOMETRY || (first == DRAW_CONTEXT && segments.getOrNull(1) == DRAW_SIZE))
    }

    /** True for a read or a call on the drawing's size that `let` or `run` hands to its lambda. */
    private fun isOfDrawing(value: KtExpression): Boolean {
        var root = unwrap(value)
        while (root is KtQualifiedExpression) root = unwrap(root.receiverExpression)
        return (root is KtThisExpression || root is KtNameReferenceExpression) && isDrawingSize(subjectOf(root))
    }

    /**
     * The value a scope function hands to its lambda under the name [root]: `x` for `it` or `box` in `x.let { box -> … }`,
     * and for `this` or a bare member of a size in `x.run { … }`.
     */
    private fun subjectOf(root: KtExpression): KtExpression? {
        if (root is KtNameReferenceExpression) {
            val name = root.getReferencedName()
            val binding = names.binding(name, root)
            if (binding is KtParameter) {
                val lambda = (binding.parent?.parent as? KtFunctionLiteral)?.parent as? KtLambdaExpression
                return lambda?.let(names::ownerOf)?.let(::letSubject)
            }
            if (binding != null) return null
            if (name == IMPLICIT_LAMBDA_PARAMETER) return insets.implicitParameterCall(root)?.let(::letSubject)
            if (name !in GEOMETRY_MEMBERS) return null
        } else if ((root as KtThisExpression).getLabelName() != null) {
            return null
        }
        val receiver = names.enclosingLambdas(root).map { (lambda) -> names.ownerOf(lambda) }.firstOrNull { !hasNoReceiver(it) }
        return receiver?.takeIf { isMemberCall(it) && names.callee(it)?.names(KOTLIN, RUN) == true }?.let(insets::scopeSubject)
    }

    private fun hasNoReceiver(call: KtCallExpression?): Boolean =
        isReceiverless(call?.let(names::callee)) || names.isRemembering(call)

    /**
     * True when [name] (`size`), bare or on the `this` that [root] is, can be the drawing's. A local or a parameter of
     * the name is not. Else the nearest receiver that is known decides: a lambda that draws or an extension on a
     * `DrawScope` has the drawing's; an extension on another type, a class of the file with a member of the name, a
     * subject with a `size` ([SIZED_TYPES]) have their own. A lambda of a function that is not known may draw, so with
     * nothing nearer it does. A `with(x) { … }` whose `x` is not known leaves the receivers around it in reach.
     */
    private fun isDrawings(name: String, root: KtExpression): Boolean {
        val isThis = root is KtThisExpression
        val label = (root as? KtThisExpression)?.getLabelName()
        val binding = if (isThis) null else names.binding(name, root)
        if (isLocal(binding, root)) return false
        var unknown = false
        var scoped = false
        for (owner in generateSequence(root.parent) { it.parent }) {
            if (owner is KtLambdaExpression) {
                if (label != null && label !in names.labelsOf(owner)) continue
                val call = names.ownerOf(owner)
                if (isDrawingCall(call)) return true
                if (label == null && hasNoReceiver(call)) continue
                val subject = insets.scopeSubject(call)
                if (subject == null) {
                    if (label != null) return true
                    unknown = true
                } else {
                    if (isDrawScope(subject)) return true
                    if (isThis || subjectType(subject) in SIZED_TYPES) return false
                    scoped = true
                }
            } else if (owner is KtClassOrObject) {
                if (label != null && owner.name != label) continue
                if (hasMember(owner, name)) return false
                if (label != null) return true
            } else if (owner is KtCallableDeclaration && owner.receiverTypeReference != null && (label == null || owner.name == label)) {
                return typeName(owner.receiverTypeReference) in DRAW_SCOPE_TYPES || (label == null && unknown)
            }
        }
        // A top-level or an imported one, else an inherited one or one of another file.
        return binding == null && (isThis || names.imports[name] == null) && (unknown || !scoped)
    }

    /** True when [binding] is a local or a parameter at [at]. A constructor's plain parameter ends where a function begins. */
    private fun isLocal(binding: KtNamedDeclaration?, at: PsiElement): Boolean = when {
        binding is KtProperty -> binding.isLocal
        binding !is KtParameter -> binding != null
        binding.hasValOrVar() -> false
        binding.parent?.parent !is KtPrimaryConstructor -> true
        else -> generateSequence(at.parent) { it.parent }.takeWhile { it !is KtClassOrObject }
            .none { it is KtNamedFunction || it is KtPropertyAccessor }
    }

    private fun hasMember(owner: KtClassOrObject, name: String): Boolean =
        names.memberRead(listOf(owner), listOf(name)) != null || owner.primaryConstructorParameters.any { it.hasValOrVar() && it.name == name }

    private fun isDrawingCall(call: KtCallExpression?): Boolean {
        val callee = call?.let(names::callee) ?: return false
        return callee.simpleName in DRAWING_CALLS && callee.isUnder(COMPOSE_PREFIX) && names.rivals(call).isEmpty()
    }

    /** True when `with([subject]) { … }` makes the drawing's scope or context the receiver. */
    private fun isDrawScope(subject: KtExpression): Boolean {
        val value = unwrap(subject)
        if (value is KtNameReferenceExpression && value.getReferencedName() == DRAW_CONTEXT) return isDrawings(DRAW_CONTEXT, value)
        return subjectType(value) in DRAW_SCOPE_TYPES || (value is KtThisExpression && isDrawings(DRAW_SIZE, value))
    }

    private fun subjectType(subject: KtExpression?): String? = (unwrap(subject) as? KtNameReferenceExpression)
        ?.let { names.binding(it.getReferencedName(), it) as? KtCallableDeclaration }?.let { typeName(it.typeReference) }

    private companion object {
        val PRODUCTS = setOf(KtTokens.MUL, KtTokens.DIV)
        val DRAW_MEMBERS = DRAW_GEOMETRY + DRAW_CONTEXT
    }
}
