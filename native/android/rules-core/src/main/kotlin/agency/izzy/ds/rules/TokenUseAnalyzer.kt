package agency.izzy.ds.rules

import agency.izzy.ds.rules.psi.PsiElement
import agency.izzy.ds.rules.psi.firstErrorElement
import org.jetbrains.kotlin.lexer.KtTokens
import org.jetbrains.kotlin.psi.KtBinaryExpression
import org.jetbrains.kotlin.psi.KtBlockExpression
import org.jetbrains.kotlin.psi.KtCallExpression
import org.jetbrains.kotlin.psi.KtConstantExpression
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
            for ((argument, parameter) in judge.sites(element)) {
                for ((bad, label) in judge.badValues(argument.getArgumentExpression(), parameter)) {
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
 * Decides, from syntax alone, which values in [file] are allowed. Nothing here recurses with the input: values are
 * judged with an explicit stack, receiver chains are walked in loops, and same-file names are resolved together by a
 * worklist (each name is proven at most once; a cycle stays unproven, so it is not a token).
 */
private class TokenJudge(private val file: KtFile, settings: TokenSettings) {
    private val symbols = settings.registrySymbols + settings.aliasSymbols
    private val foreignColorImported = RawValueAnalyzer.foreignColorImported(file)

    /** Explicit, non-star imports by the name they bring into the file (the alias, if any) → their full name. */
    private val imports: Map<String, String> = file.importDirectives
        .filter { !it.isAllUnder && it.importedFqName != null }
        .mapNotNull { directive ->
            val fqName = directive.importedFqName!!
            val local = directive.aliasName ?: fqName.shortName().asString()
            local to fqName.asString()
        }
        .toMap()

    private val declarations: Map<String, List<KtNamedDeclaration>> by lazy {
        val byName = HashMap<String, MutableList<KtNamedDeclaration>>()
        forEachCodeElement(file) { element ->
            if (element is KtNamedDeclaration) element.name?.let { byName.getOrPut(it) { mutableListOf() } += element }
        }
        byName
    }

    /** The names proven to hold allowed values: parameters, and `val`s whose value is allowed. */
    private val allowedNames: Set<String> by lazy(::resolveNames)

    private val modifierRooted = HashMap<KtExpression, Boolean>()

    /** The constrained arguments of [call], each with the parameter name its message uses. */
    fun sites(call: KtCallExpression): Map<KtValueArgument, String> {
        val name = calleeName(call) ?: return emptyMap()
        val sites = LinkedHashMap<KtValueArgument, String>()
        val everyArgument = (name in MODIFIER_CALLS && isMemberCall(call) && isModifierChain(call)) ||
            isValueCall(call)
        val defaultsColors = name.endsWith(COLORS_SUFFIX) && isMemberCall(call) && isDefaultsReceiver(call)
        for (argument in call.valueArguments) {
            val named = argument.getArgumentName()?.asName?.asString()
            when {
                everyArgument -> sites[argument] = named ?: name
                named == null -> Unit
                named in CONSTRAINED_PARAMETERS -> sites[argument] = named
                defaultsColors && named.endsWith(COLOR_SUFFIX) -> sites[argument] = named
            }
        }
        return sites
    }

    /**
     * The values under [start] that are not allowed, each as written (with its parentheses and signs) and with the
     * parameter its message names. A value call's or a gradient's arguments are judged in place, so a bad inner
     * argument is reported as itself.
     */
    fun badValues(start: KtExpression?, parameter: String, lookup: (String) -> Boolean = { it in allowedNames }):
        List<Pair<KtExpression, String>> {
        val bad = mutableListOf<Pair<KtExpression, String>>()
        val pending = ArrayList<Pair<KtExpression?, String>>()
        pending.add(start to parameter)
        while (pending.isNotEmpty()) {
            val (written, label) = pending.removeAt(pending.lastIndex)
            if (written == null) continue
            val children = judge(unwrap(written), lookup)
            when {
                children == null -> bad += written to label
                else -> children.forEach { (child, name) -> pending.add(child to (name ?: label)) }
            }
        }
        return bad
    }

    /** Null when [value] is not allowed; else what must be allowed for it to be (empty: allowed as it is). */
    private fun judge(value: KtExpression?, lookup: (String) -> Boolean): List<Pair<KtExpression?, String?>>? =
        when {
            value == null -> emptyList()
            value is KtConstantExpression || value is KtStringTemplateExpression || value is KtLambdaExpression ||
                value is KtThrowExpression || value is KtReturnExpression -> emptyList()
            RawValueAnalyzer.judgesValue(value, foreignColorImported) -> emptyList()
            value is KtIfExpression -> listOf(value.then to null, value.`else` to null)
            value is KtWhenExpression -> value.entries.map { it.expression to null }
            value is KtBlockExpression -> listOf(value.statements.lastOrNull() to null)
            value is KtBinaryExpression -> value.operationToken
                .takeIf { it == KtTokens.ELVIS || it == KtTokens.PLUS || it == KtTokens.MINUS }
                ?.let { listOf(value.left to null, value.right to null) }
            value is KtNameReferenceExpression -> emptyList<Pair<KtExpression?, String?>>()
                .takeIf { isAllowedName(value.getReferencedName(), lookup) }
            value is KtQualifiedExpression -> judgeQualified(value, lookup)
            value is KtCallExpression -> valueCallArguments(value)
            else -> null
        }

    private fun judgeQualified(value: KtQualifiedExpression, lookup: (String) -> Boolean):
        List<Pair<KtExpression?, String?>>? {
        val receiver = value.receiverExpression
        // An unlabelled `this.gap` reads as `gap`.
        if (receiver is KtThisExpression && receiver.getLabelName() == null) {
            val selector = value.selectorExpression as? KtNameReferenceExpression ?: return null
            return emptyList<Pair<KtExpression?, String?>>().takeIf { isAllowedName(selector.getReferencedName(), lookup) }
        }
        val dotted = qualifiedName(value)
        if (dotted != null) return emptyList<Pair<KtExpression?, String?>>().takeIf { isAllowedDotted(dotted, lookup) }
        if (chainRoot(value) == WINDOW_INSETS) return emptyList()
        val selector = value.selectorExpression
        if (selector is KtNameReferenceExpression && selector.getReferencedName() == STATE_VALUE) {
            // `animateDpAsState(<target>).value`
            val call = receiver as? KtCallExpression ?: return null
            return animationTarget(call)?.let { listOf(it to null) }
        }
        val call = selector as? KtCallExpression ?: return null
        val name = calleeName(call) ?: return null
        val owner = qualifiedName(receiver)
        return when {
            name == COPY_CALL -> listOf(receiver to null)
            owner != null && owner.split('.').any { DEFAULTS_OWNER.matches(it) } -> emptyList()
            else -> valueCallArguments(call)
        }
    }

    /** The arguments of a value call, a `Brush` gradient or `SolidColor(…)` to judge in its place; null for others. */
    private fun valueCallArguments(call: KtCallExpression): List<Pair<KtExpression?, String?>>? {
        if (isValueCall(call) || names(call, SOLID_COLOR)) {
            return call.valueArguments.map { it.getArgumentExpression() to it.getArgumentName()?.asName?.asString() }
        }
        if (calleeName(call) in BRUSH_GRADIENTS && isMemberCall(call) &&
            namesOwner((call.parent as KtQualifiedExpression).receiverExpression, BRUSH_OWNER)
        ) {
            return gradientColors(call)
        }
        return null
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
        if (root == WINDOW_INSETS) return true
        if (segments.dropLast(1).any { DEFAULTS_OWNER.matches(it) }) return true
        segments.zipWithNext().forEach { (owner, member) ->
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

    private fun namesOwner(receiver: KtExpression?, owner: Pair<String, String>): Boolean =
        qualifiedName(receiver)?.let { namesPath(it, owner.first, owner.second) } == true

    /** A call to [owner]: bare (as the file's imports read it) or qualified by its package. */
    private fun names(call: KtCallExpression, owner: Pair<String, String>): Boolean {
        val name = calleeName(call) ?: return false
        if (name != owner.second && imports[name] == null) return false
        if (!isMemberCall(call)) return namesPath(name, owner.first, owner.second)
        val receiver = (call.parent as KtQualifiedExpression).receiverExpression
        return qualifiedName(receiver) == owner.first && name == owner.second
    }

    /** One of [VALUE_CALLS], or `spacedBy` on `Arrangement`/`Arrangement.Absolute`, each Compose's own. */
    private fun isValueCall(call: KtCallExpression): Boolean {
        val name = calleeName(call) ?: return false
        if (name == SPACED_BY) {
            if (!isMemberCall(call)) return false
            val receiver = (call.parent as KtQualifiedExpression).receiverExpression
            return SPACED_BY_OWNERS.any { namesOwner(receiver, ARRANGEMENT_PACKAGE to it) }
        }
        val local = imports[name]?.substringAfterLast('.') ?: name
        val owner = VALUE_CALLS[local] ?: return false
        return names(call, owner)
    }

    private fun isDefaultsReceiver(call: KtCallExpression): Boolean {
        val receiver = (call.parent as KtQualifiedExpression).receiverExpression
        return qualifiedName(receiver)?.split('.')?.lastOrNull()?.let { DEFAULTS_OWNER.matches(it) } == true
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
                    it == MODIFIER_PARAMETER || namesPath(it, COMPOSE_MODIFIER.first, COMPOSE_MODIFIER.second)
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

    /** The simple name a chain of receivers starts at (`WindowInsets` in `WindowInsets.systemBars.x()`). */
    private fun chainRoot(expression: KtExpression): String? {
        var current: KtExpression? = expression
        while (current is KtQualifiedExpression) current = current.receiverExpression
        return (current as? KtNameReferenceExpression)?.getReferencedName()
    }

    /** The target value of an `animate*AsState(…)` call (`targetValue =` or the first positional argument). */
    private fun animationTarget(call: KtCallExpression): KtExpression? {
        if (calleeName(call)?.let { ANIMATE_AS_STATE.matches(it) } != true) return null
        val arguments = call.valueArguments
        val argument = arguments.firstOrNull { it.getArgumentName()?.asName?.asString() == TARGET_VALUE }
            ?: arguments.firstOrNull()?.takeIf { it.getArgumentName() == null }
        return argument?.getArgumentExpression()
    }

    /**
     * Proves names allowed together. A name is allowed when it has same-file declarations and every one is a
     * parameter (of a function, constructor or lambda), a `val` whose initializer is allowed, or a `val … by
     * animate*AsState(<allowed>)`. Each evaluation records the names it read; a name is evaluated again only when one
     * of those is proven, so each is proven at most once and a cycle is never proven.
     */
    private fun resolveNames(): Set<String> {
        val proven = HashSet<String>()
        val dependents = HashMap<String, MutableSet<String>>()
        val queue = ArrayDeque(declarations.keys)
        val queued = HashSet(declarations.keys)
        while (queue.isNotEmpty()) {
            val name = queue.removeFirst()
            queued.remove(name)
            if (name in proven) continue
            val lookup = { read: String -> dependents.getOrPut(read) { HashSet() }.add(name); read in proven }
            if (declarations.getValue(name).all { isAllowedDeclaration(it, lookup) }) {
                proven += name
                dependents[name].orEmpty().forEach { if (it !in proven && queued.add(it)) queue.addLast(it) }
            }
        }
        return proven
    }

    private fun isAllowedDeclaration(declaration: KtNamedDeclaration, lookup: (String) -> Boolean): Boolean =
        when {
            declaration is KtParameter -> true
            declaration !is KtProperty || declaration.isVar -> false
            declaration.hasDelegate() -> (unwrap(declaration.delegateExpression) as? KtCallExpression)
                ?.let(::animationTarget)
                ?.let { badValues(it, "", lookup).isEmpty() } == true
            declaration.initializer != null -> badValues(declaration.initializer, "", lookup).isEmpty()
            else -> false
        }
}

/** [expression] inside its parentheses, signs and `!!`, which change no value. */
private fun unwrap(expression: KtExpression?): KtExpression? {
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
