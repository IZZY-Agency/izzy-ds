package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtObjectDeclaration
import org.jetbrains.kotlin.psi.KtNamedFunction
import org.jetbrains.kotlin.psi.KtClassOrObject
import org.jetbrains.kotlin.psi.KtClassBody
import org.jetbrains.kotlin.psi.KtCallableDeclaration
import org.jetbrains.kotlin.psi.KtConstantExpression
import org.jetbrains.kotlin.psi.KtDestructuringDeclaration
import org.jetbrains.kotlin.psi.KtDestructuringDeclarationEntry
import org.jetbrains.kotlin.psi.KtDotQualifiedExpression
import org.jetbrains.kotlin.psi.KtExpression
import org.jetbrains.kotlin.psi.KtFile
import org.jetbrains.kotlin.psi.KtIfExpression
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
                        found += Violation.at(RuleIds.TOKEN_USE, bad, tokenUseMessage(label, bad.text), objects)
                    }
                }
            }
        }
        return found.sortedBy { it.element.textRange.startOffset }
    }
}

/**
 * A constrained value, with the parameter name its message uses. In a [spacing] position a system inset is accepted
 * too, alone or in a sum: no token can replace an amount that is known only at run time.
 */
private data class Site(val value: KtExpression?, val parameter: String, val spacing: Boolean)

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
    private val numericAliases = NumericAliases(names)
    private val insets = Insets(names) { declarations }

    private val declarations: Map<String, List<KtNamedDeclaration>> by lazy {
        val byName = HashMap<String, MutableList<KtNamedDeclaration>>()
        forEachCodeElement(file) { element ->
            if (element is KtNamedDeclaration) element.name?.let { byName.getOrPut(it) { mutableListOf() } += element }
        }
        byName
    }

    /** The names proven to hold allowed values: parameters, and `val`s whose value is allowed. */
    private val allowedNames: Set<String> by lazy { resolveNames(spacing = false) }

    /** [allowedNames] and the names that hold a system inset (`val top = bars.calculateTopPadding()`). */
    private val spacingNames: Set<String> by lazy { resolveNames(spacing = true) }

    private val modifierRooted = HashMap<KtExpression, Boolean>()

    /**
     * The constrained values of [call], each with the parameter name its message uses (positional: the call's name as
     * written). A gradient's or `SolidColor`'s colours are sites wherever the brush is built.
     */
    fun sites(call: KtCallExpression): List<Site> {
        val name = calleeName(call) ?: return emptyList()
        val callee = names.callee(call)
        if (callee != null && isGradient(callee)) {
            return gradientColors(call).map { (value, _) -> Site(value, name, spacing = false) }
        }
        val sites = mutableListOf<Site>()
        val everyArgument = callee != null &&
            ((isModifierCall(callee) && isModifierChain(call)) || isValueCall(callee) || isSolidColor(callee))
        val defaultsColors = callee != null && callee.simpleName.endsWith(COLORS_SUFFIX) && isDefaultsOwned(callee)
        val spacing = everyArgument && takesSpacing(callee.simpleName)
        for (argument in call.valueArguments) {
            val named = argument.getArgumentName()?.asName?.asString()
            val value = argument.getArgumentExpression()
            when {
                everyArgument -> sites += Site(value, named ?: name, spacing)
                named == null -> Unit
                named == STYLE_PARAMETER && isDrawStyle(value) -> Unit
                named in CONSTRAINED_PARAMETERS -> sites += Site(value, named, named == CONTENT_PADDING)
                defaultsColors && named.endsWith(COLOR_SUFFIX) -> sites += Site(value, named, spacing = false)
            }
        }
        return sites
    }

    /** True when the arguments of [call], a modifier or a value call, are distances or sizes in the layout. */
    private fun takesSpacing(call: String): Boolean =
        call == PADDING_VALUES || call == SPACED_BY || (call in MODIFIER_CALLS && call !in DECORATION_CALLS)

    /** True when the file imports every name of [DRAW_STYLE_PACKAGE] (`import androidx.compose.ui.graphics.drawscope.*`). */
    private val drawStylesStarImported = file.importDirectives
        .any { it.isAllUnder && it.importedFqName?.asString() == DRAW_STYLE_PACKAGE }

    /**
     * True when [value] is a Compose `DrawStyle`: `Stroke(…)` or `Fill` of [DRAW_STYLE_PACKAGE], or a same-file name
     * whose every declaration is a `val` initialised with one (one step, as a `val` is followed to its token).
     */
    private fun isDrawStyle(value: KtExpression?): Boolean {
        val expression = unwrap(value)
        if (expression is KtNameReferenceExpression) {
            val found = declarations[expression.getReferencedName()]
            if (found != null) {
                return found.all { it is KtProperty && !it.isVar && !it.hasDelegate() && isDrawStyleValue(it.initializer) }
            }
        }
        return isDrawStyleValue(expression)
    }

    /**
     * True when [value] itself is drawscope's `Stroke(…)` or `Fill`: imported (an alias too) or written with its
     * package; bare only under a star import of the package and with no same-file declaration of the name, which
     * Kotlin would read first.
     */
    private fun isDrawStyleValue(value: KtExpression?): Boolean {
        val expression = unwrap(value) ?: return false
        val call = callOf(expression)
        if (call != null) {
            val callee = names.callee(call) ?: return false
            val receiver = callee.receiver
            if (receiver != null && !(receiver is Path.Static && receiver.isPackage)) return false
            return namesDrawStyle(callee.name, callee.exact, DRAW_STROKE)
        }
        val path = names.path(expression) as? Path.Static ?: return false
        return namesDrawStyle(path.name, path.exact, DRAW_FILL)
    }

    private fun namesDrawStyle(name: String, exact: Boolean, style: String): Boolean =
        if (exact) name == "$DRAW_STYLE_PACKAGE.$style"
        else name == style && drawStylesStarImported && declarations[style] == null

    fun badValues(site: Site): List<Pair<KtExpression, String>> {
        val names = if (site.spacing) spacingNames else allowedNames
        return badValues(site.value, site.parameter, site.spacing) { it in names }
    }

    /**
     * The values under [start] that are not allowed, each as written (with its parentheses and signs) and with the
     * parameter its message names. A value call's or a gradient's arguments are judged in place, so a bad inner
     * argument is reported as itself.
     */
    private fun badValues(start: KtExpression?, parameter: String, spacing: Boolean, lookup: (String) -> Boolean):
        List<Pair<KtExpression, String>> {
        val bad = mutableListOf<Pair<KtExpression, String>>()
        val pending = ArrayList<Pair<KtExpression?, String>>()
        pending.add(start to parameter)
        while (pending.isNotEmpty()) {
            val (written, label) = pending.removeAt(pending.lastIndex)
            if (written == null) continue
            val children = judge(unwrap(written), spacing, lookup)
            when {
                children == null -> bad += written to label
                else -> children.forEach { (child, name) -> pending.add(child to (name ?: label)) }
            }
        }
        return bad
    }

    /** Null when [value] is not allowed; else what must be allowed for it to be (empty: allowed as it is). */
    private fun judge(value: KtExpression?, spacing: Boolean, lookup: (String) -> Boolean):
        List<Pair<KtExpression?, String?>>? =
        when {
            value == null -> emptyList()
            value is KtConstantExpression || value is KtStringTemplateExpression || value is KtLambdaExpression ||
                value is KtThrowExpression || value is KtReturnExpression -> emptyList()
            RawValueAnalyzer.judgesValue(value, foreignColorImported) -> emptyList()
            spacing && insets.isRead(value) -> emptyList()
            value is KtIfExpression -> listOf(value.then to null, value.`else` to null)
            value is KtWhenExpression -> value.entries.map { it.expression to null }
            value is KtBlockExpression -> listOf(value.statements.lastOrNull() to null)
            value is KtBinaryExpression -> value.operationToken
                .takeIf { it == KtTokens.ELVIS || it == KtTokens.PLUS || it == KtTokens.MINUS }
                ?.let { listOf(value.left to null, value.right to null) }
            value is KtNameReferenceExpression -> emptyList<Pair<KtExpression?, String?>>()
                .takeIf { isRawAlias(value) || isAllowedName(value.getReferencedName(), lookup) }
            value is KtQualifiedExpression -> judgeQualified(value, spacing, lookup)
            value is KtCallExpression -> valueCallArguments(value, spacing)
            else -> null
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
        return calleeName(call) in LITERAL_ARGUMENT_CALLS && numericAliases.rawNumberAt(holder.getArgumentExpression()) != null
    }

    private fun judgeQualified(value: KtQualifiedExpression, spacing: Boolean, lookup: (String) -> Boolean):
        List<Pair<KtExpression?, String?>>? {
        propertyRead(value)?.let { (root, segments) ->
            return emptyList<Pair<KtExpression?, String?>>().takeIf { isAllowedRead(root, segments, lookup) }
        }
        val receiver = value.receiverExpression
        if (isWindowInsets(value)) return emptyList()
        val selector = value.selectorExpression
        if (selector is KtNameReferenceExpression && selector.getReferencedName() == STATE_VALUE) {
            // `animateDpAsState(<target>).value`, `remember { derivedStateOf { … } }.value`
            val call = callOf(unwrap(receiver))
            animationTarget(call)?.let { return listOf(it to null) }
            return names.rememberedResult(call)?.let { listOf(it to null) }
        }
        val call = selector as? KtCallExpression ?: return null
        val name = calleeName(call) ?: return null
        val owner = names.path(receiver) as? Path.Static
        return when {
            name == COPY_CALL -> listOf(receiver to null)
            owner != null && owner.name.split('.').any { DEFAULTS_OWNER.matches(it) } -> emptyList()
            else -> valueCallArguments(call, spacing)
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
     * value; on another `this` the first property is resolved by its same-file declarations; a same-file name is
     * resolved by its declarations (a CompositionLocal's `current` and a same-file class's member by theirs); `it`
     * is a runtime value; anything else is a dotted name for [isAllowedDotted], within [MAX_NAME_SEGMENTS].
     */
    private fun isAllowedRead(root: KtExpression, segments: List<String>, lookup: (String) -> Boolean): Boolean {
        if (root is KtThisExpression) {
            if (root.getLabelName() != null) return false
            return isInExtension(root) || isAllowedName(segments.first(), lookup)
        }
        val name = (root as KtNameReferenceExpression).getReferencedName()
        val found = declarations[name]
        if (found != null) {
            if (segments == listOf(COMPOSITION_LOCAL_VALUE) && found.all(::isCompositionLocal)) return true
            if (found.all { it is KtClassOrObject }) {
                val members = memberRead(found, segments)
                if (members != null) return members.all { lookup(memberKey(it)) }
            }
            return lookup(name)
        }
        if (name == IMPLICIT_LAMBDA_PARAMETER && imports[name] == null) return true
        if (segments.size + 1 > MAX_NAME_SEGMENTS) return false
        return isAllowedDotted((listOf(name) + segments).joinToString("."), lookup)
    }

    /** True when the nearest enclosing function or property of [element] is an extension: `this` is its receiver. */
    private fun isInExtension(element: PsiElement): Boolean {
        val owner = generateSequence(element.parent) { it.parent }
            .firstOrNull { it is KtNamedFunction || (it is KtProperty && !it.isLocal) || it is KtClassOrObject }
        return (owner as? KtCallableDeclaration)?.receiverTypeReference != null
    }

    /**
     * The property a qualified read names, walked from the same-file classes or objects [owners] through nested
     * classes and objects (`Outer.Inner.gap`); a class's companion members are its own (`Theme.edge`). Null when no
     * segment is a property of the owner it is read on.
     */
    private fun memberRead(owners: List<KtNamedDeclaration>, segments: List<String>): List<KtProperty>? {
        var current: List<KtClassOrObject> = owners.filterIsInstance<KtClassOrObject>()
        for (segment in segments) {
            val scopes = current.flatMap { owner -> listOf(owner) + owner.companionObjects }
            val properties = scopes.flatMap { memberIndex(it)[segment].orEmpty() }.filterIsInstance<KtProperty>()
            if (properties.isNotEmpty()) return properties
            current = scopes.flatMap { memberIndex(it)[segment].orEmpty() }.filterIsInstance<KtClassOrObject>()
            if (current.isEmpty()) return null
        }
        return null
    }

    private val memberIndexes = HashMap<KtClassOrObject, Map<String, List<KtNamedDeclaration>>>()

    /** [owner]'s own properties, classes and objects by name, indexed once per class. */
    private fun memberIndex(owner: KtClassOrObject): Map<String, List<KtNamedDeclaration>> =
        memberIndexes.getOrPut(owner) {
            owner.declarations.filter { it is KtProperty || it is KtClassOrObject }
                .filterIsInstance<KtNamedDeclaration>()
                .filter { it.name != null }
                .groupBy { it.name!! }
        }

    /** A `val` initialised by Compose's `compositionLocalOf { }` or `staticCompositionLocalOf { }`. */
    private fun isCompositionLocal(declaration: KtNamedDeclaration): Boolean {
        if (declaration !is KtProperty || declaration.isVar) return false
        val callee = names.calleeOf(unwrap(declaration.initializer)) ?: return false
        return COMPOSITION_LOCAL_FACTORIES.any { callee.names(COMPOSE_RUNTIME, it) }
    }

    /** `WindowInsets.<…>` from Compose, bare, through an import (an alias too) or fully qualified, then any calls. */
    private fun isWindowInsets(value: KtQualifiedExpression): Boolean {
        var current: KtExpression = value
        while (current is KtQualifiedExpression && current.selectorExpression !is KtNameReferenceExpression) {
            current = current.receiverExpression
        }
        if (current !is KtQualifiedExpression) return false
        val path = names.path(current)
        return path is Path.Static && path.startsWith(WINDOW_INSETS_PACKAGE, WINDOW_INSETS)
    }

    /** The arguments of a value call, a `Brush` gradient or `SolidColor(…)` to judge in its place; null for others. */
    private fun valueCallArguments(call: KtCallExpression, spacing: Boolean): List<Pair<KtExpression?, String?>>? {
        val callee = names.callee(call) ?: return null
        // A calculation that cannot be read leaves the call opaque, so it is reported as an unknown value.
        if (names.isRemembering(call)) return names.rememberedResult(call)?.let { listOf(it to null) }
        if (isValueCall(callee) || isSolidColor(callee)) {
            return call.valueArguments.map { it.getArgumentExpression() to it.getArgumentName()?.asName?.asString() }
        }
        if (isGradient(callee)) return gradientColors(call)
        if (isShapeBuilder(call, callee)) return emptyList()
        return if (spacing) insets.densityResult(call)?.let { listOf(it to null) } else null
    }

    /**
     * `GenericShape { … }`, Compose's builder form: its one argument is the trailing lambda, and no declaration of the
     * file takes the name.
     */
    private fun isShapeBuilder(call: KtCallExpression, callee: Callee): Boolean =
        isTopLevel(callee, GENERIC_SHAPE) && call.valueArguments.size == 1 && call.lambdaArguments.size == 1 &&
            declarations[calleeName(call)] == null

    private fun isGradient(callee: Callee): Boolean =
        callee.simpleName in BRUSH_GRADIENTS && callee.isMemberOf(BRUSH_OWNER.first, BRUSH_OWNER.second, callee.simpleName)

    /** Compose's `SolidColor(…)`: bare, imported (an alias too) or written with its package. */
    private fun isSolidColor(callee: Callee): Boolean = isTopLevel(callee, SOLID_COLOR)

    /** The top-level [declaration], as (package, name): bare, imported (an alias too) or written with its package. */
    private fun isTopLevel(callee: Callee, declaration: Pair<String, String>): Boolean {
        val receiver = callee.receiver
        return (receiver == null || (receiver is Path.Static && receiver.isPackage)) &&
            callee.names(declaration.first, declaration.second)
    }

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

    /** A bare name: a same-file name proven allowed, an imported token, a neutral value, or the implicit `it`. */
    private fun isAllowedName(name: String, lookup: (String) -> Boolean): Boolean {
        if (declarations[name] != null) return lookup(name)
        return name == IMPLICIT_LAMBDA_PARAMETER || isAllowedDotted(name, lookup)
    }

    /**
     * A dotted name (`DsSpace.inlineMd`, `colors.container`): a token or alias, spelled bare, fully qualified or
     * through an import (an alias too); a property read on one (`DsTypography.bodyMd.fontSize`) or on an allowed
     * same-file name (`state.title`, `it.gap`); a neutral value; a Material `*Defaults` member; a CompositionLocal's
     * `current`; or system insets.
     */
    private fun isAllowedDotted(dotted: String, lookup: (String) -> Boolean): Boolean {
        val segments = dotted.split('.')
        val root = segments.first()
        if (segments.size > 1 && declarations[root] != null) return lookup(root)
        if (segments.size > 1 && root == IMPLICIT_LAMBDA_PARAMETER) return true
        // The rest is read with the root as the imports resolve it: `BD.ContentPadding`, `Insets.systemBars`.
        val imported = imports[root]
        val resolved = if (imported != null) imported.split('.') + segments.drop(1) else segments
        val exact = imported != null || (root.firstOrNull()?.isLowerCase() == true && segments.size > 1)
        val insets = if (exact) "$WINDOW_INSETS_PACKAGE.$WINDOW_INSETS" else WINDOW_INSETS
        val full = resolved.joinToString(".")
        if (full == insets || full.startsWith("$insets.")) return true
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
        return VALUE_CALLS[callee.simpleName]?.let { isTopLevel(callee, it) } == true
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
     * The target value of a Compose `animate*AsState(…)` call (`targetValue =` or the first positional argument),
     * bare, under an import alias or fully qualified.
     */
    private fun animationTarget(call: KtCallExpression?): KtExpression? {
        val callee = call?.let(names::callee) ?: return null
        if (!ANIMATE_AS_STATE.matches(callee.simpleName) || !callee.isUnder("$ANIMATION_PACKAGE.")) return null
        val arguments = call.valueArguments
        val argument = arguments.firstOrNull { it.getArgumentName()?.asName?.asString() == TARGET_VALUE }
            ?: arguments.firstOrNull()?.takeIf { it.getArgumentName() == null }
        return argument?.getArgumentExpression()
    }

    /**
     * Proves names allowed together. A name is allowed when it has same-file declarations and every one is a
     * parameter (of a function, constructor or lambda), a `val` whose initializer (or expression-bodied getter) is
     * allowed, or a `val … by animate*AsState(<allowed>)`. Each declaration is judged once, with every same-file name
     * it reads assumed allowed, which gives whether it can be allowed at all and the names it depends on. A name is
     * then proven when its last unproven dependency is, so each dependency edge is followed once and a cycle is never
     * proven.
     */
    private fun resolveNames(spacing: Boolean): Set<String> {
        val unresolved = HashMap<String, Int>()
        val dependents = HashMap<String, MutableList<String>>()
        val ready = ArrayDeque<String>()
        for ((name, found) in declarations) {
            val reads = HashSet<String>()
            val lookup = { read: String -> reads.add(read); true }
            if (!found.all { isAllowedDeclaration(it, spacing, lookup) }) continue
            unresolved[name] = reads.size
            reads.forEach { dependents.getOrPut(it) { mutableListOf() } += name }
            if (reads.isEmpty()) ready.addLast(name)
        }
        // A class member is also proven on its own, for a read through its owner (`Card.gap`).
        for (member in declarations.values.flatten()) {
            if (member !is KtProperty || member.parent !is KtClassBody) continue
            val reads = HashSet<String>()
            if (!isAllowedDeclaration(member, spacing) { read -> reads.add(read); true }) continue
            val key = memberKey(member)
            unresolved[key] = reads.size
            reads.forEach { dependents.getOrPut(it) { mutableListOf() } += key }
            if (reads.isEmpty()) ready.addLast(key)
        }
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

    /** The proof key of one class member, apart from every other declaration of its name. */
    private fun memberKey(member: KtProperty): String = "\u0000${member.textRange.startOffset}"

    private fun isAllowedDeclaration(
        declaration: KtNamedDeclaration,
        spacing: Boolean,
        lookup: (String) -> Boolean,
    ): Boolean {
        if (declaration is KtParameter) return true
        if (declaration is KtDestructuringDeclarationEntry) {
            // `{ (a, b) -> … }` and `for ((a, b) in …)`: parameters; `val (a, b) = x`: judged by `x`, as `val a = x`.
            val destructuring = declaration.parent as? KtDestructuringDeclaration ?: return false
            if (destructuring.parent is KtParameter) return true
            if (destructuring.isVar) return false
            return destructuring.initializer?.let { badValues(it, "", spacing, lookup).isEmpty() } == true
        }
        if (declaration !is KtProperty || declaration.isVar) return false
        val getter = declaration.getter?.takeIf { !it.hasBlockBody() }?.bodyExpression
        return when {
            declaration.hasDelegate() -> callOf(unwrap(declaration.delegateExpression))
                .let { animationTarget(it) ?: names.rememberedResult(it) }
                ?.let { badValues(it, "", spacing, lookup).isEmpty() } == true
            declaration.initializer != null -> badValues(declaration.initializer, "", spacing, lookup).isEmpty()
            getter != null -> badValues(getter, "", spacing, lookup).isEmpty()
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
