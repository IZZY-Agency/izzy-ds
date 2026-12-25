package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import agency.izzy.ds.rules.psi.firstErrorElement
import java.util.IdentityHashMap
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtObjectDeclaration
import org.jetbrains.kotlin.psi.KtObjectLiteralExpression
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtClass
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtClassBody
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtConstructor
import org.jetbrains.kotlin.psi.KtDelegatedSuperTypeEntry
import org.jetbrains.kotlin.psi.KtDestructuringDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclarationEntry
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtIfExpression
import org.jetbrains.kotlin.psi.KtLambdaArgument
import org.jetbrains.kotlin.psi.KtLambdaExpression
import org.jetbrains.kotlin.psi.KtNameReferenceExpression
import org.jetbrains.kotlin.psi.KtNamedDeclaration
import org.jetbrains.kotlin.psi.KtParameter
import org.jetbrains.kotlin.psi.KtParenthesizedExpression
import org.jetbrains.kotlin.psi.KtPostfixExpression
import org.jetbrains.kotlin.psi.KtPrefixExpression
import org.jetbrains.kotlin.psi.KtProperty
import org.jetbrains.kotlin.psi.KtQualifiedExpression
import org.jetbrains.kotlin.psi.KtReturnExpression
import org.jetbrains.kotlin.psi.KtStringTemplateExpression
import org.jetbrains.kotlin.psi.KtThisExpression
import org.jetbrains.kotlin.psi.KtThrowExpression
import org.jetbrains.kotlin.psi.KtTypeReference
import org.jetbrains.kotlin.psi.KtValueArgument
import org.jetbrains.kotlin.psi.KtValueArgumentList
import org.jetbrains.kotlin.psi.KtWhenExpression

/** The names `DsTokenUse` accepts, without backticks: the registry's (Task 8) and the Material role aliases. */
data class TokenSettings(val registrySymbols: Set<String>, val aliasSymbols: Set<String>)

/**
 * `DsTokenUse`: a value at a constrained argument that is not a registry token or an alias, and not built only from
 * them. Raw values are `DsRawValue`'s and are never reported here. A file with a syntax error gets nothing:
 * [ParseHealthAnalyzer] reports it, and the adapter runs it again on the next engine.
 */
object TokenUseAnalyzer {
    fun analyze(file: KtFile, settings: TokenSettings): List<Violation> {
        if (firstErrorElement(file) != null) return emptyList()
        val judge = TokenJudge(file, settings)
        val objects = ObjectLabels()
        val reported = HashSet<PsiElement>()
        val found = mutableListOf<Violation>()
        forEachCodeElement(file) { element ->
            if (element !is KtCallExpression) return@forEachCodeElement
            for (site in judge.sites(element)) {
                for ((bad, label) in judge.badValues(site)) {
                    if (reported.add(bad)) {
                        found += Violation.at(RuleIds.TOKEN_USE, bad, judge.message(site.position, label, bad), objects)
                    }
                }
            }
        }
        return found.sortedBy { it.element.textRange.startOffset }
    }
}

/** A constrained value, with the parameter name its message uses and what may stand there besides a token. */
private data class Site(val value: KtExpression?, val parameter: String, val position: Position)

/**
 * Decides, from syntax alone, which values in [file] are allowed. Nothing here recurses with the input: values are
 * judged with an explicit stack, receiver chains are walked in loops, and same-file names are resolved together by a
 * worklist (each name is proven at most once; a cycle stays unproven, so it is not a token).
 */
private class TokenJudge(private val file: KtFile, settings: TokenSettings) {
    private val symbols = settings.registrySymbols + settings.aliasSymbols
    private val foreignColorImported = RawValueAnalyzer.foreignColorImported(file)
    private val names = Names(file)
    private val imports: Map<String, String> = names.imports
    private val insets = Insets(names) { declarations }
    private val pixels = PixelAmounts(names, insets, ::isToken)
    private val numericAliases = NumericAliases(names, pixels)

    private val declarations: Map<String, List<KtNamedDeclaration>> by lazy {
        val byName = HashMap<String, MutableList<KtNamedDeclaration>>()
        forEachCodeElement(file) { element ->
            if (element is KtNamedDeclaration) element.name?.let { byName.getOrPut(it) { mutableListOf() } += element }
        }
        byName
    }

    private val locals = Locals { declarations[it].orEmpty() }

    /** [declarations] without what only [locals] can find: what a name can be where no parameter or local has it. */
    private val fileWide: Map<String, List<KtNamedDeclaration>> by lazy {
        val wide = HashMap<String, MutableList<KtNamedDeclaration>>()
        for ((name, found) in declarations) for (declaration in found) {
            val isLocal = Locals.isLocal(declaration)
            if (!isLocal || name == IMPLICIT_LAMBDA_PARAMETER) wide.getOrPut(name) { ArrayList(1) } += declaration
            if (if (isLocal) declaration !is KtParameter else declaration is KtProperty && declaration.parent is KtClassBody) single += declaration
        }
        wide
    }

    /** Filled with [fileWide]. What is proven by itself: a local, and a class member, for a read through its owner (`Card.gap`). */
    private val single = ArrayList<KtNamedDeclaration>()

    /**
     * The names proven to hold values allowed in a position: parameters, and `val`s whose value is allowed there (a
     * system inset in a spacing one, `val top = bars.calculateTopPadding()`).
     */
    private val allowedNames = HashMap<Position, Set<String>>()

    private val modifierRooted = HashMap<KtExpression, Boolean>()

    /**
     * The constrained values of [call], each with the parameter name its message uses (positional: the call's name as
     * written). A gradient's or `SolidColor`'s colours are sites wherever the brush is built.
     */
    fun sites(call: KtCallExpression): List<Site> {
        val name = calleeName(call) ?: return emptyList()
        val callee = names.callee(call)
        if (callee != null && isGradient(callee)) {
            return gradientColors(call).map { (value, _) -> Site(value, name, Position.PLAIN) }
        }
        val sites = mutableListOf<Site>()
        val everyArgument = callee != null &&
            ((isModifierCall(callee) && isModifierChain(call)) || isValueCall(callee) || isSolidColor(callee))
        val defaultsColors = callee != null && callee.simpleName.endsWith(COLORS_SUFFIX) && isDefaultsOwned(callee)
        val position = if (everyArgument && takesSpacing(callee.simpleName)) Position.SPACING else Position.PLAIN
        pixels.sites(call).mapTo(sites) { Site(it.value, it.label, it.position) }
        for (argument in call.valueArguments) {
            val named = argument.getArgumentName()?.asName?.asString()
            val value = argument.getArgumentExpression()
            when {
                everyArgument -> sites += Site(value, named ?: name, position)
                named == null -> Unit
                named == STYLE_PARAMETER && isDrawStyle(value) -> Unit
                named in CONSTRAINED_PARAMETERS -> sites += Site(value, named, if (named == CONTENT_PADDING) Position.SPACING else Position.PLAIN)
                defaultsColors && named.endsWith(COLOR_SUFFIX) -> sites += Site(value, named, Position.PLAIN)
            }
        }
        return sites
    }

    /** True when the arguments of [call], a modifier or a value call, are distances or sizes in the layout. */
    private fun takesSpacing(call: String): Boolean =
        call == PADDING_VALUES || call == SPACED_BY || (call in MODIFIER_CALLS && call !in DECORATION_CALLS)

    /**
     * True when [value] is a Compose `DrawStyle` wherever it can come from: `Stroke(…)` or `Fill` of
     * [DRAW_STYLE_PACKAGE], through branches, remembering calls, `with(density) { … }` and the `val`s of the file. It is
     * judged where it is built.
     */
    private fun isDrawStyle(value: KtExpression?): Boolean = value != null && !otherStyles.from(value)

    private val otherStyles = Reach({ styleChoices(it).orEmpty() }) { value ->
        val choices = styleChoices(value)
        if (choices == null) !isDrawStyleValue(value) else choices.isEmpty() || null in choices
    }

    private fun styleChoices(value: KtExpression): List<KtExpression?>? =
        names.choices(value) ?: callOf(value)?.let(insets::scopeResult)?.let(::listOf)

    /**
     * True when [value] itself is drawscope's `Stroke(…)` or `Fill`, proven by the file's imports
     * ([Names.isImported]).
     */
    private fun isDrawStyleValue(value: KtExpression?): Boolean {
        val expression = unwrap(value) ?: return false
        val call = callOf(expression)
        if (call != null) {
            return names.callee(call)?.let { names.isImported(it, DRAW_STYLE_PACKAGE, DRAW_STROKE) } == true
        }
        val path = names.path(expression) as? Path.Static ?: return false
        return names.isImported(path.name, path.exact, DRAW_STYLE_PACKAGE, DRAW_FILL)
    }

    /** A name of the token owners that is no token is wrong; any other value is one the rule could not follow. */
    fun message(position: Position, label: String, bad: KtExpression): String =
        if (names.looksLikeToken(bad)) tokenUseMessage(position, label, bad.text) else unknownValueMessage(position, label, bad.text)

    fun badValues(site: Site): List<Pair<KtExpression, String>> {
        val names = allowedNames.getOrPut(site.position) { resolveNames(site.position) }
        val value = site.value ?: return emptyList()
        if (site.position.pixels) {
            numericAliases.unreadNumbersIn(value, site.position)
            if (numericAliases.isSpent(value)) return listOf(value to site.parameter)
        }
        // What an earlier site came to is reported already, or is allowed.
        return badValues(value, site.parameter, site.position, judged.getOrPut(site.position) { HashSet() }) { it in names }
    }

    private val judged = HashMap<Position, HashSet<KtExpression>>()

    /** While names are proven: the values elsewhere in the file they lead to, each to be proven once by itself. */
    private var elsewhere: ArrayDeque<KtExpression>? = null

    /**
     * The values under [start] that are not allowed, each as written (with its parentheses and signs) and with the
     * parameter its message names. A value call's or a gradient's arguments are judged in place, so a bad inner
     * argument is reported as itself. A value is judged once: a shape function's default can call the function again.
     * [start] itself is bad when it has more than [MAX_SITE_EXPRESSIONS].
     */
    private fun badValues(
        start: KtExpression?,
        parameter: String,
        position: Position,
        seen: MutableSet<KtExpression> = HashSet(),
        lookup: (String) -> Boolean,
    ): List<Pair<KtExpression, String>> {
        val bad = mutableListOf<Pair<KtExpression, String>>()
        val pending = ArrayList<Pair<KtExpression?, String>>()
        var left = MAX_SITE_EXPRESSIONS
        pending.add(start to parameter)
        while (pending.isNotEmpty()) {
            val (written, label) = pending.removeAt(pending.lastIndex)
            if (written == null || !seen.add(written)) continue
            if (left-- == 0) return listOf(start!! to parameter)
            // A default or a component of a size that a proof comes to is proven by itself, once for all who come to it.
            val outside = elsewhere?.takeIf { !start!!.textRange.contains(written.textRange) }
            if (outside != null) {
                outside.add(written)
                lookup(ownKey(written))
                continue
            }
            val children = judge(unwrap(written), position, lookup)
            when {
                children == null -> bad += written to label
                else -> children.forEach { (child, name) -> pending.add(child to (name ?: label)) }
            }
        }
        return bad
    }

    /** Null when [value] is not allowed; else what must be allowed for it to be (empty: allowed as it is). */
    private fun judge(value: KtExpression?, position: Position, lookup: (String) -> Boolean):
        List<Pair<KtExpression?, String?>>? {
        // `bars.calculateTopPadding().coerceAtLeast(DsSpace.stackXl)`: each operand in its place.
        if (position.insets) insets.clampOperands(value)?.let { operands -> return operands.map { it to null } }
        if (pixels.isOpaque(value, position)) return null
        pixels.parts(value, position)?.let { parts -> return parts.map { it to null } }
        if (position == Position.STROKE && (pixels.isGeometry(value) || pixels.isReceiverRead(value))) return emptyList()
        return when {
            value == null -> emptyList()
            value is KtConstantExpression || value is KtStringTemplateExpression || value is KtLambdaExpression ||
                value is KtThrowExpression || value is KtReturnExpression -> emptyList()
            RawValueAnalyzer.judgesValue(value, foreignColorImported) -> emptyList()
            position.insets && insets.isRead(value, position.pixels) -> emptyList()
            position == Position.INSET && insets.isCompatRead(value) -> emptyList()
            value is KtIfExpression -> listOf(value.then to null, value.`else` to null)
            value is KtWhenExpression -> value.entries.map { it.expression to null }
            value is KtBlockExpression -> listOf(value.statements.lastOrNull() to null)
            value is KtBinaryExpression -> value.operationToken
                .takeIf { it == KtTokens.ELVIS || it == KtTokens.PLUS || it == KtTokens.MINUS }
                ?.let { listOf(value.left to null, value.right to null) }
            value is KtNameReferenceExpression -> emptyList<Pair<KtExpression?, String?>>()
                .takeIf {
                    isRawAlias(value) || allowedLocal(value, lookup) ?: ((position == Position.PLAIN &&
                        isShapeObject(value.getReferencedName(), lookup)) || isAllowedName(value.getReferencedName(), lookup))
                }
            value is KtObjectLiteralExpression -> shapeDelegates(value.objectDeclaration).map { it to null }
                .takeIf { position == Position.PLAIN && isShapeClass(value.objectDeclaration) }
            value is KtQualifiedExpression -> judgeQualified(value, position, lookup)
            value is KtCallExpression -> valueCallArguments(value, position, lookup)
            else -> null
        }
    }

    /**
     * True when [name] is a whole argument of a numeric site (`RoundedCornerShape(percent)`) and `DsRawValue` traces
     * it to a raw number: that rule reports it at the literal, so this one asks it first and says nothing.
     */
    private fun isRawAlias(name: KtNameReferenceExpression): Boolean {
        var argument: PsiElement = name
        while (true) {
            val parent = argument.parent
            if (parent is KtParenthesizedExpression || (parent is KtPrefixExpression &&
                    (parent.operationToken == KtTokens.MINUS || parent.operationToken == KtTokens.PLUS))) {
                argument = parent
            } else {
                break
            }
        }
        val holder = argument.parent as? KtValueArgument ?: return false
        val call = (holder.parent as? KtValueArgumentList)?.parent as? KtCallExpression ?: return false
        val numeric = calleeName(call) in LITERAL_ARGUMENT_CALLS || names.isShapeConstructor(call) ||
            pixels.sites(call).any { it.value === holder.getArgumentExpression() }
        return numeric && numericAliases.rawNumberAt(holder.getArgumentExpression()) != null
    }

    private fun judgeQualified(value: KtQualifiedExpression, position: Position, lookup: (String) -> Boolean):
        List<Pair<KtExpression?, String?>>? {
        propertyRead(value)?.let { (root, segments) ->
            return emptyList<Pair<KtExpression?, String?>>().takeIf { isAllowedRead(root, segments, lookup) }
        }
        val receiver = value.receiverExpression
        val selector = value.selectorExpression
        if (selector is KtNameReferenceExpression && selector.getReferencedName() == STATE_VALUE) {
            // `animateDpAsState(<target>).value`, `remember { derivedStateOf { … } }.value`
            return names.stateContent(callOf(unwrap(receiver)))?.let { listOf(it to null) }
        }
        val call = selector as? KtCallExpression ?: return null
        val name = calleeName(call) ?: return null
        val owner = names.path(receiver) as? Path.Static
        return when {
            // Colours, text styles and shapes have a `copy`; no spacing value has, so one there is the project's own.
            name == COPY_CALL -> if (position != Position.PLAIN) null else listOf(receiver to null)
            owner != null && owner.name.split('.').any { DEFAULTS_OWNER.matches(it) } -> emptyList()
            else -> valueCallArguments(call, position, lookup)
        }
    }

    /**
     * A chain of property reads through `.` and `?.` (`state?.child?.gap`), walked iteratively at any length: its root
     * and its selectors, root first; null when a link is not a name.
     */
    private fun propertyRead(value: KtQualifiedExpression): Pair<KtExpression, List<String>>? {
        val segments = ArrayList<String>()
        var current: KtExpression? = value
        while (current is KtQualifiedExpression) {
            val selector = current.selectorExpression as? KtNameReferenceExpression ?: return null
            segments.add(selector.getReferencedName())
            current = current.receiverExpression
        }
        if (current !is KtNameReferenceExpression && current !is KtThisExpression) return null
        segments.reverse()
        return current to segments
    }

    /**
     * A property read is allowed when its root is: an unlabelled `this` in an extension reads its receiver, a runtime
     * value; on another `this` the first property is resolved by its same-file declarations; a parameter or local is
     * itself; another same-file name is resolved by its declarations (a CompositionLocal's `current` and a same-file
     * class's member by theirs); `it`
     * is a runtime value; anything else is a dotted name for [isAllowedDotted], within [MAX_NAME_SEGMENTS].
     */
    private fun isAllowedRead(root: KtExpression, segments: List<String>, lookup: (String) -> Boolean): Boolean {
        if (root is KtThisExpression) {
            if (root.getLabelName() != null) return false
            return names.isInExtension(root) || isAllowedName(segments.first(), lookup)
        }
        val name = (root as KtNameReferenceExpression).getReferencedName()
        val local = locals.at(name, root)
        if (local != null) return (segments == listOf(COMPOSITION_LOCAL_VALUE) && isCompositionLocal(local)) || allowedLocal(root, lookup) == true
        val found = fileWide[name]
        if (found != null) {
            if (segments == listOf(COMPOSITION_LOCAL_VALUE) && found.all(::isCompositionLocal)) return true
            if (found.all { it is KtClassOrObject }) {
                val members = names.memberRead(found, segments)
                if (members != null) return members.all { lookup(ownKey(it)) }
            }
            return lookup(name)
        }
        if (name == IMPLICIT_LAMBDA_PARAMETER && imports[name] == null) return true
        if (segments.size + 1 > MAX_NAME_SEGMENTS) return false
        return isAllowedDotted((listOf(name) + segments).joinToString("."), lookup)
    }

    /** A `val` initialised by Compose's `compositionLocalOf { }` or `staticCompositionLocalOf { }`. */
    private fun isCompositionLocal(declaration: KtNamedDeclaration): Boolean {
        if (declaration !is KtProperty || declaration.isVar) return false
        val callee = names.calleeOf(unwrap(declaration.initializer)) ?: return false
        return COMPOSITION_LOCAL_FACTORIES.any { callee.names(COMPOSE_RUNTIME, it) }
    }

    /** The arguments of a value call, a `Brush` gradient or `SolidColor(…)` to judge in its place; null for others. */
    private fun valueCallArguments(call: KtCallExpression, position: Position, lookup: (String) -> Boolean):
        List<Pair<KtExpression?, String?>>? {
        val callee = names.callee(call) ?: return null
        // A calculation that cannot be read leaves the call opaque, so it is reported as an unknown value.
        if (names.isRemembering(call)) return names.rememberedResult(call)?.let { listOf(it to null) }
        if (isValueCall(callee) || isSolidColor(callee)) {
            return call.valueArguments.map { it.getArgumentExpression() to it.getArgumentName()?.asName?.asString() }
        }
        if (isGradient(callee)) return gradientColors(call)
        if (isShapeBuilder(call, callee)) return emptyList()
        if (position == Position.PLAIN) return ownShapeArguments(call, callee, lookup)
        return if (position.insets) insets.densityResult(call)?.let { listOf(it to null) } else null
    }

    /**
     * The arguments of a call to the file's own shape function ([isShapeFunction], when its body is allowed) or shape
     * class ([isShapeClass], when its delegate is allowed), and the defaults of the parameters it leaves out. Null for
     * any other call, and when one of these is a number: neither rule would see it inside, so the call stays an unknown
     * value.
     */
    private fun ownShapeArguments(call: KtCallExpression, callee: Callee, lookup: (String) -> Boolean):
        List<Pair<KtExpression?, String?>>? {
        if (callee.exact || callee.receiver != null) return null
        // A constructor is a declaration under its class's name.
        val found = declarations[callee.name].orEmpty().filter { it !is KtConstructor<*> }.ifEmpty { return null }
        val overloads = when {
            found.all { it is KtNamedFunction && isShapeFunction(it) } -> {
                if (!lookup(shapeKey(callee.name))) return null
                found.map { (it as KtNamedFunction).valueParameters }
            }
            found.all { it is KtClass && isShapeClass(it) } -> {
                if (!found.all { hasAllowedDelegates(it as KtClass, lookup) }) return null
                found.flatMap { owner ->
                    listOf((owner as KtClass).primaryConstructorParameters) + owner.secondaryConstructors.map { it.valueParameters }
                }
            }
            else -> return null
        }
        val amounts = defaultsUsed(call, overloads) + call.valueArguments.mapNotNull { it.getArgumentExpression() }
        if (amounts.any(numericAliases::holdsRawNumber)) return null
        return amounts.map { it to null }
    }

    /**
     * The defaults [call] uses: those of the parameters it leaves out. Which of several [overloads] it calls depends on
     * types, so all their defaults count.
     */
    private fun defaultsUsed(call: KtCallExpression, overloads: List<List<KtParameter>>): List<KtExpression> {
        val used = overloads.singleOrNull()?.let { omittedParameters(call, it) } ?: overloads.flatten()
        return used.mapNotNull { it.defaultValue }
    }

    /** The [parameters] that no argument of [call] sets; null when an argument has no place among them. */
    private fun omittedParameters(call: KtCallExpression, parameters: List<KtParameter>): List<KtParameter>? {
        val set = HashSet<KtParameter>()
        val vararg = parameters.indexOfFirst { it.isVarArg }
        call.valueArguments.forEachIndexed { index, argument ->
            val name = argument.getArgumentName()?.asName?.asString()
            set += when {
                name != null -> parameters.firstOrNull { it.name == name }
                argument is KtLambdaArgument -> parameters.lastOrNull()
                vararg in 0..index -> parameters[vararg]
                else -> parameters.getOrNull(index)
            } ?: return null
        }
        return parameters.filter { it !in set }
    }

    /** `fun ticket(…) = <a shape>`: no receiver, an expression body, and a shape by its declared type or by that body. */
    private fun isShapeFunction(function: KtNamedFunction): Boolean {
        if (function.receiverTypeReference != null || function.hasBlockBody()) return false
        if (function.typeReference != null) return isShapeType(function.typeReference)
        val call = callOf(unwrap(function.bodyExpression)) ?: return false
        return names.isShapeConstructor(call) || names.callee(call)?.let { isShapeBuilder(call, it) } == true
    }

    /**
     * A class or object of the file that is a `Shape`: it draws by code, as a [GENERIC_SHAPE] does, or hands over to its
     * [shapeDelegates].
     */
    private fun isShapeClass(owner: KtClassOrObject): Boolean = owner.superTypeListEntries.any { isShapeType(it.typeReference) }

    /** `RoundedCornerShape(…)` in `Shape by RoundedCornerShape(…)`: the shape [owner] is. */
    private fun shapeDelegates(owner: KtClassOrObject): List<KtExpression?> = owner.superTypeListEntries
        .filterIsInstance<KtDelegatedSuperTypeEntry>().filter { isShapeType(it.typeReference) }.map { it.delegateExpression }

    private fun hasAllowedDelegates(owner: KtClassOrObject, lookup: (String) -> Boolean): Boolean =
        shapeDelegates(owner).isEmpty() || lookup(delegateKey(owner))

    private fun isShapeObject(name: String, lookup: (String) -> Boolean): Boolean = fileWide[name]
        ?.all { it is KtObjectDeclaration && isShapeClass(it) && hasAllowedDelegates(it, lookup) } == true

    /** One of [SHAPE_TYPES], as the imports resolve it, unless the file declares a type of that name. */
    private fun isShapeType(reference: KtTypeReference?): Boolean {
        val written = reference?.text?.removeSuffix("?") ?: return false
        val name = imports[written] ?: written
        val pkg = SHAPE_TYPES[name.substringAfterLast('.')] ?: return false
        return declarations[written] == null && (name == "$pkg.${name.substringAfterLast('.')}" || name in SHAPE_TYPES)
    }

    /** The proof key of the file's shape function [name], apart from every value of its name. */
    private fun shapeKey(name: String): String = "\u0001$name"

    /** The proof key of what a shape class or object of the file delegates to. */
    private fun delegateKey(owner: KtClassOrObject): String = "\u0002${owner.textRange.startOffset}"

    /**
     * `GenericShape { … }`, Compose's builder form: its one argument is the trailing lambda, and no declaration of the
     * file takes the name.
     */
    private fun isShapeBuilder(call: KtCallExpression, callee: Callee): Boolean =
        callee.isTopLevel(GENERIC_SHAPE) && call.valueArguments.size == 1 && call.lambdaArguments.size == 1 &&
            declarations[calleeName(call)] == null

    private fun isGradient(callee: Callee): Boolean =
        callee.simpleName in BRUSH_GRADIENTS && callee.isMemberOf(BRUSH_OWNER.first, BRUSH_OWNER.second, callee.simpleName)

    /** Compose's `SolidColor(…)`: bare, imported (an alias too) or written with its package. */
    private fun isSolidColor(callee: Callee): Boolean = callee.isTopLevel(SOLID_COLOR)

    /**
     * A gradient's colours: the `colors`/`colorStops` argument (named, or the first positional one, or every
     * positional `stop to colour` pair), each list element, and each pair's colour. Offsets and tile modes carry no
     * token kind and are left alone.
     */
    private fun gradientColors(call: KtCallExpression): List<Pair<KtExpression?, String?>> {
        val arguments = call.valueArguments.filter { argument ->
            val name = argument.getArgumentName()?.asName?.asString()
            if (name != null) name in BRUSH_COLOR_PARAMETERS
            else argument == call.valueArguments.first() || isPair(argument.getArgumentExpression())
        }
        val colors = mutableListOf<Pair<KtExpression?, String?>>()
        for (argument in arguments) {
            val value = unwrap(argument.getArgumentExpression())
            val list = value as? KtCallExpression
            val elements = if (list != null && calleeName(list) in COLOR_LIST_CALLS) {
                list.valueArguments.map { it.getArgumentExpression() }
            } else {
                listOf(argument.getArgumentExpression())
            }
            elements.forEach { element ->
                val pair = unwrap(element) as? KtBinaryExpression
                colors += (if (pair != null && isPair(pair)) pair.right else element) to null
            }
        }
        return colors
    }

    private fun isPair(expression: KtExpression?): Boolean =
        (unwrap(expression) as? KtBinaryExpression)?.operationReference?.getReferencedName() == PAIR_CALL

    /** Whether the parameter or local that [read] names is allowed; null when it names neither. */
    private fun allowedLocal(read: KtNameReferenceExpression, lookup: (String) -> Boolean): Boolean? =
        locals.at(read.getReferencedName(), read)?.let { it is KtParameter || lookup(ownKey(it)) }

    /**
     * A bare name that no parameter or local has: a same-file name proven allowed, an imported token, a neutral value, or
     * the implicit `it`.
     */
    private fun isAllowedName(name: String, lookup: (String) -> Boolean): Boolean {
        if (fileWide[name] != null) return lookup(name)
        return name == IMPLICIT_LAMBDA_PARAMETER || isAllowedDotted(name, lookup)
    }

    /**
     * A dotted name (`DsSpace.inlineMd`, `colors.container`): a token or alias, spelled bare, fully qualified or
     * through an import (an alias too); a property read on one (`DsTypography.bodyMd.fontSize`) or on an allowed
     * same-file name (`state.title`, `it.gap`); a neutral value; a Material `*Defaults` member; or a CompositionLocal's
     * `current`.
     */
    private fun isAllowedDotted(dotted: String, lookup: (String) -> Boolean): Boolean {
        val segments = dotted.split('.')
        val root = segments.first()
        if (segments.size > 1 && fileWide[root] != null) return lookup(root)
        if (segments.size > 1 && root == IMPLICIT_LAMBDA_PARAMETER) return true
        // The rest is read with the root as the imports resolve it: `BD.ContentPadding`.
        val imported = imports[root]
        val resolved = if (imported != null) imported.split('.') + segments.drop(1) else segments
        if (resolved.dropLast(1).any { DEFAULTS_OWNER.matches(it) }) return true
        resolved.zipWithNext().forEach { (owner, member) ->
            if (COMPOSITION_LOCAL.matches(owner) && member == COMPOSITION_LOCAL_VALUE) return true
        }
        if (NEUTRAL_VALUES.any { (name, pkg) -> namesPath(dotted, pkg, name) }) return true
        return (segments.size downTo 1).any { isSymbol(segments.subList(0, it)) }
    }

    /**
     * True when [segments] spell a token or alias: through an import of their first segment (any trailing part of
     * the imported name, `agency.x.DsSpace.inlineMd` imported as `gap`), bare, or after a package prefix.
     */
    private fun isSymbol(segments: List<String>): Boolean {
        val imported = imports[segments.first()]
        if (imported != null) {
            val full = imported.split('.') + segments.drop(1)
            return full.indices.any { full.subList(it, full.size).joinToString(".") in symbols }
        }
        if (segments.joinToString(".") in symbols) return true
        val packageEnd = segments.indexOfFirst { it.firstOrNull()?.isLowerCase() != true }
        return packageEnd > 0 && segments.subList(packageEnd, segments.size).joinToString(".") in symbols
    }

    /** True when [value] is a token or alias, or a property read on one, whose first name no binding takes. */
    private fun isToken(value: KtExpression): Boolean {
        if (value !is KtNameReferenceExpression && value !is KtQualifiedExpression) return false
        val segments = qualifiedName(value)?.split('.') ?: return false
        return fileWide[segments.first()] == null && locals.at(segments.first(), value) == null &&
            (segments.size downTo 1).any { isSymbol(segments.subList(0, it)) }
    }

    /** True when [dotted] names `<pkg>.<path>`: in full, through an import of its first segment, or bare. */
    private fun namesPath(dotted: String, pkg: String, path: String): Boolean {
        val first = dotted.substringBefore('.')
        val imported = imports[first]
        val full = if (imported != null) imported + dotted.removePrefix(first) else null
        return if (full != null) full == "$pkg.$path" else dotted == path || dotted == "$pkg.$path"
    }

    /** A Compose `Modifier` member: bare in the chain, or imported (an alias too) from Compose. */
    private fun isModifierCall(callee: Callee): Boolean =
        callee.receiver != null && callee.simpleName in MODIFIER_CALLS && callee.isUnder(COMPOSE_PREFIX)

    /** One of [VALUE_CALLS], or `spacedBy` of `Arrangement`/`Arrangement.Absolute`, each Compose's own. */
    private fun isValueCall(callee: Callee): Boolean {
        if (callee.simpleName == SPACED_BY) {
            return SPACED_BY_OWNERS.any { callee.isMemberOf(ARRANGEMENT_PACKAGE, it, SPACED_BY) }
        }
        return VALUE_CALLS[callee.simpleName]?.let(callee::isTopLevel) == true
    }

    /** A call on a Material `*Defaults` owner (`ButtonDefaults.buttonColors`, `BD.buttonColors`), or imported from one. */
    private fun isDefaultsOwned(callee: Callee): Boolean {
        val owner = (callee.receiver as? Path.Static)?.name ?: callee.name.substringBeforeLast('.', "").takeIf { callee.exact }
        return owner?.split('.')?.lastOrNull()?.let { DEFAULTS_OWNER.matches(it) } == true
    }

    /**
     * True when [call]'s receiver chain starts at Compose's `Modifier` (bare, imported or qualified) or at a name
     * `modifier`. The walk is a loop, and each receiver's answer is kept, so a long chain is walked once.
     */
    private fun isModifierChain(call: KtCallExpression): Boolean {
        val path = ArrayList<KtExpression>()
        var current: KtExpression? = (call.parent as KtQualifiedExpression).receiverExpression
        var result: Boolean? = null
        while (result == null) {
            val known = current?.let { modifierRooted[it] }
            result = when {
                known != null -> known
                current == null -> false
                current is KtNameReferenceExpression -> current.getReferencedName().let {
                    it == MODIFIER_PARAMETER || (names.binding(it, current) == null &&
                        namesPath(it, COMPOSE_MODIFIER.first, COMPOSE_MODIFIER.second))
                }
                qualifiedName(current)?.let { namesPath(it, COMPOSE_MODIFIER.first, COMPOSE_MODIFIER.second) } == true -> true
                current is KtQualifiedExpression -> {
                    path.add(current)
                    current = current.receiverExpression
                    null
                }
                else -> false
            }
        }
        path.forEach { modifierRooted[it] = result }
        return result
    }

    /**
     * Proves names allowed together. A name is allowed when it has declarations that are not local to a function and every
     * one is a parameter (of a constructor), a `val` whose initializer (or expression-bodied getter) is
     * allowed, or a `val … by animate*AsState(<allowed>)`. A local is proven by itself in the same way.
     * Each declaration is judged once, with every same-file name
     * it reads assumed allowed, which gives whether it can be allowed at all and the names it depends on. A name is
     * then proven when its last unproven dependency is, so each dependency edge is followed once and a cycle is never
     * proven.
     */
    private fun resolveNames(position: Position): Set<String> {
        val unresolved = HashMap<String, Int>()
        val dependents = HashMap<String, MutableList<String>>()
        val ready = ArrayDeque<String>()
        val values = ArrayDeque<KtExpression>()
        val asked = HashSet<String>()
        elsewhere = values
        for ((name, found) in fileWide) {
            val reads = HashSet<String>(4)
            val lookup = { read: String -> reads.add(read); true }
            if (!found.all { isAllowedDeclaration(it, position, lookup) }) continue
            unresolved[name] = reads.size
            reads.forEach { dependents.getOrPut(it) { ArrayList(1) } += name }
            if (reads.isEmpty()) ready.addLast(name)
        }
        for (declaration in single) {
            val reads = HashSet<String>(4)
            if (!isAllowedDeclaration(declaration, position) { read -> reads.add(read); true }) continue
            val key = ownKey(declaration)
            unresolved[key] = reads.size
            reads.forEach { dependents.getOrPut(it) { ArrayList(1) } += key }
            if (reads.isEmpty()) ready.addLast(key)
        }
        for ((name, found) in declarations) {
            if (position != Position.PLAIN || !found.all { it is KtNamedFunction && isShapeFunction(it) }) continue
            val reads = HashSet<String>(4)
            val lookup = { read: String -> reads.add(read); true }
            if (!found.all { badValues((it as KtNamedFunction).bodyExpression, "", position, lookup = lookup).isEmpty() }) continue
            unresolved[shapeKey(name)] = reads.size
            reads.forEach { dependents.getOrPut(it) { ArrayList(1) } += shapeKey(name) }
            if (reads.isEmpty()) ready.addLast(shapeKey(name))
        }
        for (owner in if (position == Position.PLAIN) declarations.values.flatten() else emptyList()) {
            val delegates = if (owner is KtClassOrObject) shapeDelegates(owner) else emptyList()
            if (delegates.isEmpty()) continue
            val reads = HashSet<String>(4)
            val lookup = { read: String -> reads.add(read); true }
            if (!delegates.all { it != null && badValues(it, "", position, lookup = lookup).isEmpty() }) continue
            val key = delegateKey(owner as KtClassOrObject)
            unresolved[key] = reads.size
            reads.forEach { dependents.getOrPut(it) { ArrayList(1) } += key }
            if (reads.isEmpty()) ready.addLast(key)
        }
        while (values.isNotEmpty()) {
            val value = values.removeFirst()
            val key = ownKey(value)
            if (!asked.add(key)) continue
            val reads = HashSet<String>(4)
            if (badValues(value, "", position) { read -> reads.add(read); true }.isNotEmpty()) continue
            unresolved[key] = reads.size
            reads.forEach { dependents.getOrPut(it) { ArrayList(1) } += key }
            if (reads.isEmpty()) ready.addLast(key)
        }
        elsewhere = null
        val proven = HashSet<String>()
        while (ready.isNotEmpty()) {
            val name = ready.removeFirst()
            proven += name
            for (dependent in dependents[name].orEmpty()) {
                val left = unresolved.getValue(dependent) - 1
                unresolved[dependent] = left
                if (left == 0) ready.addLast(dependent)
            }
        }
        return proven
    }

    /**
     * The proof key of one local or class member, apart from every other declaration of its name, or of one value, for the
     * proofs that come to it from elsewhere in the file.
     */
    private fun ownKey(element: PsiElement): String = ownKeys.getOrPut(element) { "\u0000${ownKeys.size}" }

    private val ownKeys = IdentityHashMap<PsiElement, String>()

    private fun isAllowedDeclaration(
        declaration: KtNamedDeclaration,
        position: Position,
        lookup: (String) -> Boolean,
    ): Boolean {
        if (declaration is KtParameter) return true
        if (declaration is KtDestructuringDeclarationEntry) {
            // `{ (a, b) -> … }` and `for ((a, b) in …)`: parameters; `val (a, b) = x`: judged by `x`, as `val a = x`.
            val destructuring = declaration.parent as? KtDestructuringDeclaration ?: return false
            if (destructuring.parent is KtParameter) return true
            if (destructuring.isVar) return false
            return destructuring.initializer?.let { badValues(it, "", position, lookup = lookup).isEmpty() } == true
        }
        if (declaration !is KtProperty || declaration.isVar) return false
        val getter = declaration.getter?.takeIf { !it.hasBlockBody() }?.bodyExpression
        return when {
            declaration.hasDelegate() -> names.stateContent(callOf(unwrap(declaration.delegateExpression)))
                ?.let { badValues(it, "", position, lookup = lookup).isEmpty() } == true
            declaration.initializer != null -> badValues(declaration.initializer, "", position, lookup = lookup).isEmpty()
            getter != null -> badValues(getter, "", position, lookup = lookup).isEmpty()
            else -> false
        }
    }
}

/** [expression] inside its parentheses, signs and `!!`, which change no value. */
internal fun unwrap(expression: KtExpression?): KtExpression? {
    var current = expression
    while (true) {
        current = when {
            current is KtParenthesizedExpression -> current.expression
            current is KtPrefixExpression &&
                (current.operationToken == KtTokens.MINUS || current.operationToken == KtTokens.PLUS) ->
                current.baseExpression
            current is KtPostfixExpression && current.operationToken == KtTokens.EXCLEXCL -> current.baseExpression
            else -> return current
        }
    }
}
