package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.KtNodeTypes
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtImportList
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtPackageDirective
import org.jetbrains.kotlin.psi.KtParenthesizedExpression
import org.jetbrains.kotlin.psi.KtPrefixExpression
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtValueArgument
import org.jetbrains.kotlin.psi.KtValueArgumentList
import org.jetbrains.kotlin.psi.KtWhenExpression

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
        val names = Names(file)
        val colorSources = lazy { ColorSources(names) }
        val colors = { colorSources.value }
        val androidColorImported = file.importDirectives.any {
            it.importedFqName?.asString() == ANDROID_COLOR && it.aliasName == null
        }

        val foreignColorImported = foreignColorImported(file)
        val pixels = PixelAmounts(names, Insets(names))
        val aliases = NumericAliases(names, pixels)
        val reported = HashSet<PsiElement>()
        // A number reached through an alias is reported at its literal, once however many sites name it.
        val flagNumber = { site: KtExpression ->
            val literal = aliases.rawNumberAt(site)
            if (literal != null && reported.add(literal)) flag(literal)
        }
        val flagNumbers = { argument: KtExpression ->
            aliases.unreadNumbersIn(argument).forEach { if (reported.add(it)) flag(it) }
        }

        forEachCodeElement(file) { element ->
            when (element) {
                is KtQualifiedExpression ->
                    if (isRawUnit(element) || isNamedValue(element, androidColorImported, names) || isRawFactoryCall(element, names)) {
                        flag(element)
                    }
                is KtCallExpression -> {
                    for (site in pixels.sites(element)) {
                        aliases.unreadNumbersIn(site.value, site.position).filter(reported::add).forEach {
                            found += Violation.at(RuleIds.RAW_VALUE, it, rawPixelMessage(site.position, site.label, it.text), objects)
                        }
                    }
                    if (names.isShapeConstructor(element)) {
                        element.valueArguments.mapNotNull { it.getArgumentExpression() }.forEach(flagNumbers)
                    } else {
                        rawArguments(element, colors, foreignColorImported, names, aliases, ::flag, flagNumber)
                    }
                }
                is KtBinaryExpression -> element.right?.takeIf { isKeyframesTiming(element, aliases) }?.let(flagNumber)
            }
        }
        return found.sortedBy { it.element.textRange.startOffset }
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
    internal fun judgesValue(expression: KtExpression?, foreignColorImported: Boolean, names: Names): Boolean {
        val value = unwrapAmount(expression)
        if (isNumericLiteral(value)) return true
        val call = value as? KtCallExpression ?: (value as? KtDotQualifiedExpression)?.selectorExpression as? KtCallExpression
        val constructor = calleeName(call)
        if (call != null && constructor in RAW_VALUE_CONSTRUCTORS) {
            return isComposeConstructor(call, constructor!!, foreignColorImported, names)
        }
        if (value is KtQualifiedExpression && isUnitRead(value)) return true
        if (value !is KtDotQualifiedExpression) return false
        val selector = value.selectorExpression
        if (selector is KtNameReferenceExpression && selector.getReferencedName() != COMPANION &&
            valueOwner(value.receiverExpression, names) != null
        ) {
            return true
        }
        return isRawFactoryCall(value, names)
    }

    /** What a call flags: itself for a raw-value constructor, else the raw amounts among its arguments. */
    private fun rawArguments(
        expression: KtCallExpression,
        colors: () -> ColorSources,
        foreignColorImported: Boolean,
        names: Names,
        aliases: NumericAliases,
        flag: (PsiElement) -> Unit,
        flagNumber: (KtExpression) -> Unit,
    ) {
        val name = calleeName(expression)
        when {
            name != null && name in RAW_VALUE_CONSTRUCTORS -> {
                if (isComposeConstructor(expression, name, foreignColorImported, names) &&
                    !isZeroConstruction(expression, name)
                ) {
                    flag(expression)
                }
            }
            isLiteralArgumentCall(expression, names) -> expression.valueArguments
                .mapNotNull { it.getArgumentExpression() }
                .forEach(flagNumber)
            name == "copy" && isMemberCall(expression) -> {
                val receiver = (expression.parent as KtQualifiedExpression).receiverExpression
                val colorReceiver by lazy { colors().isColor(receiver) }
                expression.valueArguments
                    .filterIndexed { index, argument ->
                        // The receiver is resolved only for a positional argument that would be flagged.
                        if (aliases.rawNumberAt(argument.getArgumentExpression()) == null) return@filterIndexed false
                        val parameter = argument.getArgumentName()?.asName?.asString()
                            ?: COPY_CHANNEL_PARAMETERS.getOrNull(index)?.takeIf { colorReceiver }
                        parameter in COPY_CHANNEL_PARAMETERS
                    }
                    .forEach { argument ->
                        // A literal channel is reported with its name (`alpha = 0.5f`); an alias at its literal.
                        val value = argument.getArgumentExpression()!!
                        if (isRawNumber(value)) flag(argument) else flagNumber(value)
                    }
            }
        }
    }

    /** One of [LITERAL_ARGUMENT_CALLS], not a function of the file: shared with `DsTokenUse`, which leaves its numbers here. */
    internal fun isLiteralArgumentCall(call: KtCallExpression, names: Names): Boolean =
        calleeName(call) in LITERAL_ARGUMENT_CALLS && !names.isOwnCall(call)

    /**
     * True unless the call is the file's own or some other type of the same name: a qualified one must be in the constructor's Compose
     * package (`java.awt.Color(…)` isn't), and a bare `Color` in a file that imports another `Color` is that one.
     */
    private fun isComposeConstructor(call: KtCallExpression, name: String, foreignColorImported: Boolean, names: Names): Boolean {
        if (!isMemberCall(call)) return !names.isOwnCall(call) && (name != COLOR_OWNER || !foreignColorImported)
        val receiver = (call.parent as KtQualifiedExpression).receiverExpression
        return qualifiedName(receiver) == CONSTRUCTOR_PACKAGES[name]
    }

    /** `<x>.dp`, `<x>.sp` or `<x>.em` (or `?.`), unless `<x>` is a zero literal (`0.dp`, `0.0F.em`). */
    private fun isRawUnit(expression: KtQualifiedExpression): Boolean =
        isUnitRead(expression) && !isZeroLiteral(expression.receiverExpression)

    /**
     * `<x>.dp`, `<x>.sp`, `<x>.em`, through `.` or `?.`: a unit read this rule judges, flagged or zero. Shared with
     * [judgesValue], so `DsTokenUse` leaves exactly what this rule reports.
     */
    private fun isUnitRead(expression: KtQualifiedExpression): Boolean =
        (expression.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() in RAW_UNIT_PROPERTIES

    /**
     * `Color.Red`, `FontWeight.Bold`, `FontFamily.Monospace`: a named member of a design-value owner, also through
     * `Companion` or the owner's fully qualified name. `Companion` itself is never a value. `android.graphics.Color`
     * (fully qualified, or a bare `Color` when the file imports it without an alias) has its own neutral members.
     */
    private fun isNamedValue(expression: KtQualifiedExpression, androidColorImported: Boolean, names: Names): Boolean {
        if (expression !is KtDotQualifiedExpression) return false
        val member = (expression.selectorExpression as? KtNameReferenceExpression)?.getReferencedName() ?: return false
        if (member == COMPANION) return false
        val receiver = expression.receiverExpression
        val owner = valueOwner(receiver, names) ?: return false
        val name = qualifiedName(receiver)?.removeSuffix(".$COMPANION")
        val android = name == ANDROID_COLOR || (owner == COLOR_OWNER && name == owner && androidColorImported)
        return member !in (if (android) ANDROID_COLOR_NEUTRAL else NAMED_VALUE_OWNERS.getValue(owner))
    }

    /** `Color.hsv(…)`, `Color.hsl(…)`: a raw-value factory called on its owner. */
    private fun isRawFactoryCall(expression: KtQualifiedExpression, names: Names): Boolean {
        if (expression !is KtDotQualifiedExpression) return false
        val call = expression.selectorExpression as? KtCallExpression ?: return false
        val owner = valueOwner(expression.receiverExpression, names) ?: return false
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

    /**
     * `durationMillis = <literal>` or `delayMillis = <literal>`, bare or on the builder's `this`, whose nearest
     * enclosing lambda is a `keyframes { }` lambda.
     */
    private fun isKeyframesTiming(expression: KtBinaryExpression, aliases: NumericAliases): Boolean {
        if (expression.operationToken != KtTokens.EQ) return false
        val target = builderProperty(expression.left) ?: return false
        if (target !in KEYFRAMES_TIMING_PROPERTIES || aliases.rawNumberAt(expression.right) == null) return false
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

/** The binary operators whose operands `DsTokenUse` judges one by one. */
internal val READ_THROUGH = setOf(KtTokens.ELVIS, KtTokens.PLUS, KtTokens.MINUS)

/**
 * Numbers at a numeric site (a literal argument, a `keyframes` timing, a `copy` channel), read through immutable
 * same-file aliases: `val slow = 300; tween(slow)` is the raw `300`. An alias is a visible `val`
 * without a delegate or getter whose initializer is a literal or another alias; zero stays neutral and a `var` or a
 * cycle is no number. Each declaration is followed once per file.
 */
internal class NumericAliases(private val names: Names, private val pixels: PixelAmounts) {
    private val literals = HashMap<KtProperty, KtExpression?>()

    /** The raw (non-zero) number [site] is, as written: [site] itself, or the literal its alias chain ends at. */
    fun rawNumberAt(site: KtExpression?): KtExpression? {
        if (isRawNumber(site)) return site
        val value = throughRemember(site)
        if (value !== site && isNumericLiteral(value)) return value?.takeIf(::isRawNumber)
        val reference = value as? KtNameReferenceExpression ?: return null
        return literalOf(reference)?.takeIf(::isRawNumber)
    }

    /**
     * [expression] without parentheses and signs, read through Compose's `remember { … }` and `derivedStateOf { … }`
     * to their calculation's result as `DsTokenUse` reads it ([Names.rememberedResult]); nested ones in a loop.
     */
    private fun throughRemember(expression: KtExpression?): KtExpression? {
        var current = unwrapAmount(expression)
        while (current is KtCallExpression && names.isRemembering(current)) {
            current = unwrapAmount(names.rememberedResult(current) ?: return null)
        }
        return current
    }

    /** The expressions walked in each position: a later site that comes to one gives nothing new. */
    private val visited = HashMap<Position, HashSet<KtExpression>>()
    private val spent = HashSet<KtExpression>()

    /**
     * Every raw number the shape or pixel [argument] can be or adds up from, as written: through the branches, sums, remembered
     * values and same-file `val`s that `DsTokenUse` reads for a token, so a number it leaves here is never lost. Each
     * expression is walked once per file and position. In a pixel [position] the parts [PixelAmounts.parts] names are
     * read too, a factor is no amount, and what [PixelAmounts.isOpaque] is not followed. An argument of more than
     * [MAX_SITE_EXPRESSIONS] is an unknown value ([isSpent]) and gives nothing.
     */
    fun unreadNumbersIn(argument: KtExpression, position: Position = Position.PLAIN): List<KtExpression> {
        val found = ArrayList<KtExpression>()
        val pending = ArrayList<KtExpression?>()
        val walked = visited.getOrPut(position) { HashSet() }
        var left = MAX_SITE_EXPRESSIONS
        pending.add(argument)
        while (pending.isNotEmpty()) {
            val written = pending.removeAt(pending.lastIndex) ?: continue
            if (!walked.add(written)) continue
            if (left-- == 0) {
                spent.add(argument)
                return emptyList()
            }
            val value = unwrap(written)
            if (pixels.isOpaque(value, position)) continue
            val parts = pixels.parts(value, position)
            if (parts != null) {
                pending.addAll(parts)
                continue
            }
            if (position == Position.STROKE && pixels.isGeometry(value)) continue
            if (isRawNumber(value)) found.add(written)
            pending.addAll(operands(value))
            if (value is KtNameReferenceExpression || value is KtQualifiedExpression) follow(value, pending, position)
        }
        return found
    }

    /** True when [argument], once walked, was longer than the budget. */
    fun isSpent(argument: KtExpression): Boolean = argument in spent

    /** What [value] can be or adds up from, as written in its place. */
    private fun operands(value: KtExpression?): List<KtExpression?> = when (value) {
        is KtIfExpression -> listOf(value.then, value.`else`)
        is KtWhenExpression -> value.entries.map { it.expression }
        is KtBlockExpression -> listOf(value.statements.lastOrNull())
        is KtBinaryExpression -> if (value.operationToken in READ_THROUGH) listOf(value.left, value.right) else emptyList()
        is KtCallExpression -> listOf(names.rememberedResult(value))
        is KtQualifiedExpression -> listOf(stateRead(value) ?: names.rememberedResult(callOf(value)))
        else -> emptyList()
    }

    private val rawNumbers = Reach(
        { value -> operands(value) + names.propertiesOf(value).filter { !it.isVar }.map(names::contentOf) },
        ::isRawNumber,
    )

    /** True when [unreadNumbersIn] a plain position has a number for [argument], whichever were reported before. */
    fun holdsRawNumber(argument: KtExpression): Boolean = rawNumbers.from(argument)

    private fun follow(read: KtExpression, pending: MutableList<KtExpression?>, position: Position) {
        if (position.pixels) pending.addAll(pixels.held(read))
        else names.propertiesOf(read).filter { !it.isVar }.mapTo(pending, names::contentOf)
    }

    /** `animateIntAsState(50).value`, `remember { derivedStateOf { 50 } }.value`: the state's content. */
    private fun stateRead(value: KtQualifiedExpression): KtExpression? {
        val selector = value.selectorExpression as? KtNameReferenceExpression ?: return null
        if (selector.getReferencedName() != STATE_VALUE) return null
        return names.stateContent(callOf(unwrap(value.receiverExpression)))
    }

    private fun literalOf(start: KtNameReferenceExpression): KtExpression? {
        val chain = ArrayList<KtProperty>() // in order, to cache the result along it
        val inChain = HashSet<KtProperty>() // membership, so a cycle check costs the same at any length
        var reference = start
        var result: KtExpression? = null
        while (true) {
            val declaration = names.binding(reference.getReferencedName(), reference) as? KtProperty ?: break
            if (declaration in literals) {
                result = literals[declaration]
                break
            }
            if (declaration in inChain || declaration.isVar || declaration.hasDelegate() || declaration.getter != null) break
            chain += declaration
            inChain += declaration
            val initializer = throughRemember(declaration.initializer)
            if (isNumericLiteral(initializer)) {
                result = initializer
                break
            }
            reference = initializer as? KtNameReferenceExpression ?: break
        }
        chain.forEach { literals[it] = result }
        return result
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
 * null for anything else, such as `other.Color`, or a `Color` that the file declares.
 */
internal fun valueOwner(receiver: KtExpression?, names: Names): String? {
    val aliased = names.unaliased(receiver)
    val name = (aliased ?: qualifiedName(receiver))?.removeSuffix(".$COMPANION") ?: return null
    val owner = name.substringAfterLast('.')
    if (owner !in NAMED_VALUE_OWNERS) return null
    if (aliased == null && name == owner && names.isOwn(receiver)) return null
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
