package agency.izzy.ds.rules

import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.util.concurrent.ConcurrentHashMap

/**
 * A config value that must be a list of strings ([name] is its full key, for the message): absent is empty; a scalar or
 * a list holding anything else fails the run on both engines alike (1.23.8 would split a scalar on commas, 2.0.0-alpha.6
 * would refuse it).
 */
fun stringList(name: String, raw: Any?): List<String> = when {
    raw == null -> emptyList()
    raw is List<*> && raw.all { it is String } -> raw.map { it as String }
    else -> error("$name must be a list of strings, not ${raw::class.simpleName} ${raw.toString().take(80)}")
}

/** Why a run without `IzzyDs.analysedFilesReport` fails: each engine's listener throws it from its init. */
const val NO_TARGET = "IzzyDs.analysedFilesReport is not set: the izzy-ds rules JAR runs only under the izzy-ds source stage"

/**
 * Which files every kit rule ran on in this detekt run. detekt's SARIF names no analysed files, so the source stage
 * would otherwise take a file with no finding as a pass even when the kit's rules never saw it. Each kit rule calls
 * [register] when detekt builds it and [mark] at the end of its own visit of a file, once its analyzer ran and its
 * findings were converted, so a rule detekt does not run on a file (inactive, path-filtered, kept off by a file-level
 * suppression) and a rule that throws never mark it. The engine's file listener calls [finish] from
 * `onProcessComplete`, which both engines reach only when every rule returned from the file, and writes [report] when
 * detekt finishes. A file is listed only with all four marks and its finish; the list's `rules` are the kit rules
 * detekt built in this run. A file missing from the report is never a pass for the stage.
 */
object AnalysedFiles {
    /** The rules that must all finish a file for it to count as analysed, in the order the rule set lists them. */
    val RULES: List<String> = listOf(RuleIds.TOKEN_USE, RuleIds.RAW_VALUE, RuleIds.HARDCODED_TEXT, RuleIds.UNPARSABLE)

    private val marks = ConcurrentHashMap<String, MutableSet<String>>()
    private val finished = ConcurrentHashMap.newKeySet<String>()
    private val registered = ConcurrentHashMap.newKeySet<String>()

    /** Called from the listener's `onStart`: what came before (2.0.0-alpha.6's metadata builds of each rule) does not count. */
    fun reset() {
        marks.clear()
        finished.clear()
        registered.clear()
    }

    /** detekt built the kit rule [ruleId] in this run. */
    fun register(ruleId: String) {
        registered.add(ruleId)
    }

    /** Detekt reached the end of [path]: every rule it ran there returned. */
    fun finish(path: String) {
        finished.add(path)
    }

    /** The rule [ruleId] finished its visit of [path]. */
    fun mark(path: String, ruleId: String) {
        marks.computeIfAbsent(path) { ConcurrentHashMap.newKeySet() }.add(ruleId)
    }

    /** The paths among [paths] that every one of [RULES] finished and that detekt finished, sorted. */
    fun complete(paths: List<String>): List<String> =
        paths.filter { p -> p in finished && marks[p]?.containsAll(RULES) == true }.distinct().sorted()

    /** `{"version":1,"engine":…,"rules":[the registered kit rules, in RULES' order],"files":[…]}` and a newline. */
    fun report(engine: String, files: List<String>): String =
        "{\"version\":1,\"engine\":${json(engine)},\"rules\":[${RULES.filter { it in registered }.joinToString(",") { json(it) }}]," +
            "\"files\":[${files.joinToString(",") { json(it) }}]}\n"

    /**
     * Writes [text] to [target] through a fresh file beside it, moved into place, so the stage never reads half a
     * list. An empty [target] fails the run: the kit's rules run only under the izzy-ds source stage, which always
     * names the path, so a run without one must not look like a run whose list went missing.
     */
    fun write(target: String, text: String) {
        check(target.isNotEmpty()) { NO_TARGET }
        val path = Path.of(target)
        val partial = path.resolveSibling("${path.fileName}.partial")
        Files.writeString(partial, text, StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE)
        Files.move(partial, path, StandardCopyOption.ATOMIC_MOVE)
    }

    private fun json(value: String): String = buildString {
        append('"')
        for (c in value) {
            when {
                c == '"' -> append("\\\"")
                c == '\\' -> append("\\\\")
                c < ' ' || c in '\u007f'..'\u009f' || c == ' ' || c == ' ' -> append("\\u%04x".format(c.code))
                else -> append(c)
            }
        }
        append('"')
    }
}
