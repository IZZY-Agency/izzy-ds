package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtExpression

/**
 * Whether a value leads to one that [holds], through the [sources] it is made of. Every answer is kept, whichever it is,
 * so each value of the file is walked once however many places ask; a cycle leads nowhere. Nothing is reported from
 * here, so what is kept never hides a finding.
 */
internal class Reach(
    private val sources: (KtExpression) -> List<KtExpression?>,
    private val holds: (KtExpression) -> Boolean,
) {
    private val known = HashMap<KtExpression, Boolean>()

    fun from(start: KtExpression?): Boolean {
        val first = unwrap(start) ?: return false
        known[first]?.let { return it }
        // Each value seen, with those that are made of it: all of them hold what it holds.
        val readers = HashMap<KtExpression, MutableList<KtExpression>>().apply { put(first, ArrayList()) }
        val holding = ArrayList<KtExpression>()
        val pending = ArrayList<KtExpression>().apply { add(first) }
        while (pending.isNotEmpty()) {
            val value = pending.removeAt(pending.lastIndex)
            val answer = known[value] ?: if (holds(value)) true else null
            if (answer == true) holding.add(value)
            if (answer != null) continue
            for (written in sources(value)) {
                val source = unwrap(written) ?: continue
                val seen = readers[source]
                if (seen != null) {
                    seen.add(value)
                } else {
                    readers[source] = arrayListOf(value)
                    pending.add(source)
                }
            }
        }
        holding.forEach { known[it] = true }
        while (holding.isNotEmpty()) {
            for (reader in readers.getValue(holding.removeAt(holding.lastIndex))) {
                if (known.put(reader, true) != true) holding.add(reader)
            }
        }
        readers.keys.forEach { known.putIfAbsent(it, false) }
        return known.getValue(first)
    }
}
