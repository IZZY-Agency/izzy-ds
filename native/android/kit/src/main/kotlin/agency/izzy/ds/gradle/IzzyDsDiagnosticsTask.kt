package agency.izzy.ds.gradle

import org.gradle.api.DefaultTask
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.TaskAction
import org.gradle.work.DisableCachingByDefault

/** `izzyDsDiagnostics`: prints, as exactly one JSON line, what the kit set in the module's Android build. */
@DisableCachingByDefault(because = "It prints the configuration; there is nothing to cache.")
abstract class IzzyDsDiagnosticsTask : DefaultTask() {
    @get:Input
    abstract val json: Property<String>

    init {
        outputs.upToDateWhen { false }
    }

    @TaskAction
    fun print() {
        println(json.get())
    }
}

/** A minimal JSON writer for the diagnostics line: strings, booleans, numbers, null, string lists and maps. */
internal fun toJson(value: Any?): String = when (value) {
    null -> "null"
    is Boolean, is Int -> value.toString()
    is String -> buildString {
        append('"')
        for (c in value) {
            when {
                c == '"' -> append("\\\"")
                c == '\\' -> append("\\\\")
                c == '\n' -> append("\\n")
                c == '\r' -> append("\\r")
                c == '\t' -> append("\\t")
                c < ' ' || c == ' ' || c == ' ' -> append("\\u%04x".format(c.code))
                else -> append(c)
            }
        }
        append('"')
    }
    is Map<*, *> -> value.entries.joinToString(",", "{", "}") { (k, v) -> "${toJson(k.toString())}:${toJson(v)}" }
    is Iterable<*> -> value.joinToString(",", "[", "]") { toJson(it) }
    else -> error("toJson: unsupported ${value::class}")
}
