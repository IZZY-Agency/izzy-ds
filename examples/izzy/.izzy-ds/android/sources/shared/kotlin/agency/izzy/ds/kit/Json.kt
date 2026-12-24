package agency.izzy.ds.kit

/*
 * The kit's JSON, written for the few files of a rendered run. Not org.json: in a JVM run Robolectric asks the tester for
 * its previews once outside its sandbox, where org.json is the Android Gradle plugin's not-mocked stub.
 *
 * parseJson gives a Map<String, Any?> for an object (keys in order), a List<Any?> for an array, a String, a Long for an
 * integer, a Double for any other number, a Boolean or null. Anything that is not one whole JSON text throws.
 */

fun parseJson(text: String): Any? {
    val p = JsonParser(text)
    p.space()
    val value = p.value()
    p.space()
    require(p.at == text.length) { "JSON: unexpected text at offset ${p.at}" }
    return value
}

/** [s] as a JSON string: quotes, backslash and control characters escaped, everything else as is. */
fun jsonString(s: String): String = buildString(s.length + 2) {
    append('"')
    for (c in s) {
        when {
            c == '"' -> append("\\\"")
            c == '\\' -> append("\\\\")
            c == '\n' -> append("\\n")
            c == '\r' -> append("\\r")
            c == '\t' -> append("\\t")
            c < ' ' || c == '\u2028' || c == '\u2029' -> append("\\u%04x".format(c.code))
            else -> append(c)
        }
    }
    append('"')
}

/** A JSON value from Kotlin: null, Boolean, Int, Long, a finite Double (else null), String, List or Map with String keys. */
fun jsonValue(v: Any?): String = when (v) {
    null -> "null"
    is Boolean -> v.toString()
    is Int, is Long -> v.toString()
    is Double -> if (v.isFinite()) v.toString() else "null"
    is String -> jsonString(v)
    is List<*> -> v.joinToString(",", "[", "]") { jsonValue(it) }
    is Map<*, *> -> v.entries.joinToString(",", "{", "}") { (k, value) -> jsonString(k as String) + ":" + jsonValue(value) }
    else -> throw IllegalArgumentException("JSON: no form for ${v::class.java.name}")
}

private class JsonParser(val s: String) {
    var at = 0

    fun space() {
        while (at < s.length && s[at] in " \t\r\n") at++
    }

    fun value(): Any? {
        require(at < s.length) { "JSON: unexpected end" }
        return when (val c = s[at]) {
            '{' -> obj()
            '[' -> arr()
            '"' -> str()
            't' -> word("true", true)
            'f' -> word("false", false)
            'n' -> word("null", null)
            else -> if (c == '-' || c in '0'..'9') num() else throw IllegalArgumentException("JSON: unexpected '$c' at offset $at")
        }
    }

    private fun word(w: String, v: Any?): Any? {
        require(s.startsWith(w, at)) { "JSON: unexpected text at offset $at" }
        at += w.length
        return v
    }

    private fun expect(c: Char) {
        space()
        require(at < s.length && s[at] == c) { "JSON: expected '$c' at offset $at" }
        at++
    }

    private fun obj(): Map<String, Any?> {
        at++
        val out = LinkedHashMap<String, Any?>()
        space()
        if (at < s.length && s[at] == '}') { at++; return out }
        while (true) {
            space()
            require(at < s.length && s[at] == '"') { "JSON: expected a key at offset $at" }
            val k = str()
            require(k !in out) { "JSON: duplicate key $k" }
            expect(':')
            space()
            out[k] = value()
            space()
            require(at < s.length) { "JSON: unexpected end" }
            if (s[at] == ',') { at++; continue }
            expect('}')
            return out
        }
    }

    private fun arr(): List<Any?> {
        at++
        val out = ArrayList<Any?>()
        space()
        if (at < s.length && s[at] == ']') { at++; return out }
        while (true) {
            space()
            out += value()
            space()
            require(at < s.length) { "JSON: unexpected end" }
            if (s[at] == ',') { at++; continue }
            expect(']')
            return out
        }
    }

    private fun str(): String {
        at++
        val b = StringBuilder()
        while (true) {
            require(at < s.length) { "JSON: unterminated string" }
            val c = s[at++]
            when {
                c == '"' -> return b.toString()
                c == '\\' -> {
                    require(at < s.length) { "JSON: unterminated string" }
                    when (val e = s[at++]) {
                        '"', '\\', '/' -> b.append(e)
                        'b' -> b.append('\b')
                        'f' -> b.append('\u000c')
                        'n' -> b.append('\n')
                        'r' -> b.append('\r')
                        't' -> b.append('\t')
                        'u' -> {
                            require(at + 4 <= s.length) { "JSON: short \\u escape" }
                            b.append(s.substring(at, at + 4).toInt(16).toChar())
                            at += 4
                        }
                        else -> throw IllegalArgumentException("JSON: bad escape \\$e")
                    }
                }
                c < ' ' -> throw IllegalArgumentException("JSON: control character in a string at offset ${at - 1}")
                else -> b.append(c)
            }
        }
    }

    private fun num(): Any {
        val start = at
        if (s[at] == '-') at++
        while (at < s.length && s[at] in "0123456789.eE+-") at++
        val t = s.substring(start, at)
        require(Regex("-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?").matches(t)) { "JSON: bad number $t" }
        return if (t.any { it in ".eE" }) t.toDouble() else t.toLongOrNull() ?: t.toDouble()
    }
}
