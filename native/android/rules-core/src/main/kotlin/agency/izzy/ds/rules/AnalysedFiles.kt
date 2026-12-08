package agency.izzy.ds.rules

import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.StandardOpenOption
import java.util.concurrent.ConcurrentHashMap

/**
 * Which files every kit rule ran on in this detekt run. detekt's SARIF names no analysed files, so the source stage
 * would otherwise take a file with no finding as a pass even when the kit's rules never saw it. Each engine's rule
 * wrapper calls [mark] for a file it was given (active and not excluded; a file-level suppression still counts, since
 * the stage reports every suppression marker itself). The engine's file listener calls [finish] from
 * `onProcessComplete`, which both engines reach only when every rule returned from the file (a rule that throws ends
 * detekt's run before it), and writes [report] when detekt finishes. A file is listed only with all four marks and its
 * finish. A file missing from the report is an `error` for the stage, never a pass.
 */
/** Why a run without `IzzyDs.analysedFilesReport` fails: each engine's listener throws it from its init. */
const val NO_TARGET = "IzzyDs.analysedFilesReport is not set: the izzy-ds rules JAR runs only under the izzy-ds source stage"

object AnalysedFiles {
    /** The rules a file must have been given to count as analysed, in the order the rule set lists them. */
    val RULES: List<String> = listOf(RuleIds.TOKEN_USE, RuleIds.RAW_VALUE, RuleIds.HARDCODED_TEXT, RuleIds.UNPARSABLE)

    private val marks = ConcurrentHashMap<String, MutableSet<String>>()
    private val finished = ConcurrentHashMap.newKeySet<String>()

    fun reset() {
        marks.clear()
        finished.clear()
    }

    /** Detekt reached the end of [path]: every rule it ran there returned. */
    fun finish(path: String) {
        finished.add(path)
    }

    fun mark(path: String, ruleId: String) {
        marks.computeIfAbsent(path) { ConcurrentHashMap.newKeySet() }.add(ruleId)
    }

    /** The paths among [paths] that every one of [RULES] was given and that detekt finished, sorted. */
    fun complete(paths: List<String>): List<String> =
        paths.filter { p -> p in finished && marks[p]?.containsAll(RULES) == true }.distinct().sorted()

    /** `{"version":1,"engine":…,"rules":[…],"files":[…]}` and a newline. */
    fun report(engine: String, files: List<String>): String =
        "{\"version\":1,\"engine\":${json(engine)},\"rules\":[${RULES.joinToString(",") { json(it) }}]," +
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
