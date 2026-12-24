package agency.izzy.ds.kit

import java.io.File

/** The render matrix izzy-ds generated (`izzy-ds-render-matrix.json`), from the path a run passes as `izzyds.matrix`. */
fun readMatrix(path: String): RenderMatrix = parseMatrix(File(path).readText())

fun parseMatrix(text: String): RenderMatrix {
    val m = parseJson(text) as? Map<*, *> ?: throw IllegalArgumentException("the render matrix is not a JSON object")
    return RenderMatrix(
        version = m.int("version"),
        defaultBrand = m.string("defaultBrand"),
        brands = m.strings("brands"),
        appearances = m.strings("appearances"),
        configs = m.list("configs").map { c ->
            val e = c as? Map<*, *> ?: throw IllegalArgumentException("a render matrix config is not an object")
            val rc = e["config"] as? Map<*, *> ?: throw IllegalArgumentException("config ${e["key"]} has no config object")
            MatrixConfig(
                key = e.string("key"),
                config = RenderConfig(rc.string("brand"), rc.string("appearance"), rc.string("direction"), rc.string("textSize"), rc.string("locale")),
                qualifier = e.string("qualifier"),
                fontScale = (e["fontScale"] as? Number ?: throw IllegalArgumentException("config ${e["key"]} has no fontScale")).toDouble(),
                night = e["night"] as? Boolean ?: throw IllegalArgumentException("config ${e["key"]} has no night"),
                tiers = e.strings("tiers"),
                screenshotEngine = e.string("screenshotEngine"),
            )
        },
    )
}

/**
 * The configurations a run of [tier] renders, written once for the JVM and the emulator runs (izzy-ds's own selection,
 * `rendered.ts`): those whose tiers hold [tier], and of those, every PR configuration and the others whose brand the app
 * ships ([appBrands]; empty means every brand of the matrix).
 */
fun selectConfigs(matrix: RenderMatrix, tier: String, appBrands: List<String>): List<MatrixConfig> =
    matrix.configs.filter { tier in it.tiers && ("pr" in it.tiers || appBrands.isEmpty() || it.config.brand in appBrands) }

/** The names each of an emulator run's lists can hold: a component is a spec's name, a brand a token set's. */
private val RUNNER_NAMES = mapOf("izzyds.components" to Regex("[A-Z][A-Za-z0-9]*"), "izzyds.brands" to Regex("[a-z][a-z0-9-]*"))

/**
 * The names an emulator run's runner argument [argument] lists in [value], joined with `:`; none when it is missing or empty.
 * Not the JVM run's `,`: AGP 9.4.1 hands a runner argument over only up to its first comma. No name can hold a `:`
 * ([RUNNER_NAMES]). A list with anything else in it stops the run, which would otherwise render a part of what was asked.
 * What AGP cut can't be seen from here: izzy-ds holds the answers against what it asked for.
 */
internal fun runnerNames(argument: String, value: String?): List<String> {
    if (value.isNullOrEmpty()) return emptyList()
    val names = value.split(':')
    val name = RUNNER_NAMES.getValue(argument)
    check(names.all { name.matches(it) }) { "izzy-ds: the runner argument $argument is \"$value\", not names (${name.pattern}) joined with \":\"" }
    return names
}

/** One gallery entry in one configuration: what the emulator run shows and audits. */
data class GalleryUnit(val component: String, val state: String, val config: MatrixConfig)

/**
 * The units an emulator run renders: every entry of [gallery] whose component is in [components] (empty means every one),
 * in each of [configs]. An entry the gallery lists twice stops the run, as two previews of one unit do on the JVM.
 */
fun galleryUnits(gallery: List<Pair<String, String>>, components: Set<String>, configs: List<MatrixConfig>): List<GalleryUnit> {
    val kept = gallery.filter { (component, _) -> components.isEmpty() || component in components }
    val twice = kept.groupBy { it }.filterValues { it.size > 1 }.keys
    check(twice.isEmpty()) { "izzy-ds: the gallery lists an entry twice (component, state): ${twice.joinToString()}" }
    return kept.flatMap { (component, state) -> configs.map { GalleryUnit(component, state, it) } }
}

private fun Map<*, *>.string(k: String): String = this[k] as? String ?: throw IllegalArgumentException("the render matrix has no string $k")
private fun Map<*, *>.int(k: String): Int = (this[k] as? Long)?.toInt() ?: throw IllegalArgumentException("the render matrix has no integer $k")
private fun Map<*, *>.list(k: String): List<*> = this[k] as? List<*> ?: throw IllegalArgumentException("the render matrix has no list $k")
private fun Map<*, *>.strings(k: String): List<String> = list(k).map { it as? String ?: throw IllegalArgumentException("$k holds a non-string") }
