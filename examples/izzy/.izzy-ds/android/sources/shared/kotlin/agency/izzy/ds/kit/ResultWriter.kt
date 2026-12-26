package agency.izzy.ds.kit

import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID

/*
 * The files of one rendered run, as izzy-ds reads them (`src/adapters/android/render-results.ts`; the format is izzy-ds's
 * `test/fixtures/android/rendered/example/README.md`, version 1). A run's folder holds only the plan, the gallery, one
 * result and one PNG per unit: nothing else is written there, and each file appears whole (written beside, then renamed).
 */

/**
 * Where a unit's result goes in its run folder: `results/<h>.json`, `<h>` the first 16 lowercase hex digits of SHA-256
 * over the UTF-8 of `component NUL state NUL matrixKey`.
 */
fun resultFileName(component: String, state: String, matrixKey: String): String = "results/${unitHash(component, state, matrixKey)}.json"

/** The 16 hex digits that name a unit's files ([resultFileName]; the run's PNG copy uses them too). */
fun unitHash(component: String, state: String, matrixKey: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest("$component\u0000$state\u0000$matrixKey".toByteArray(Charsets.UTF_8))
    return digest.joinToString("") { "%02x".format(it) }.substring(0, 16)
}

/** The one serialiser of a result, used here by [writeResult] and on the emulator through `writeTestOutput`. */
fun resultJson(result: RenderUnitResult): String = jsonValue(
    linkedMapOf(
        "version" to 1,
        "run" to result.run,
        "engine" to result.engine,
        "component" to result.component,
        "state" to result.state,
        "matrixKey" to result.matrixKey,
        "screenshot" to result.screenshot?.let { s ->
            linkedMapOf(
                "path" to s.path,
                "roborazzi" to s.roborazzi?.let { v ->
                    linkedMapOf("type" to v.type, "diffPercentage" to v.diffPercentage, "golden" to v.golden, "actual" to v.actual, "compare" to v.compare)
                },
            )
        },
        "a11y" to result.a11y?.map { a -> linkedMapOf("check" to a.check, "type" to a.type, "id" to a.id, "element" to a.element, "elementOrAncestorNotEnabled" to a.elementOrAncestorNotEnabled, "elementAgainstScrollableEdge" to a.elementAgainstScrollableEdge, "elementFullSize" to a.elementFullSize?.let { linkedMapOf("width" to it.width, "height" to it.height, "cut" to it.cut) }, "message" to a.message, "elementName" to a.elementName?.let { linkedMapOf("name" to it.name, "count" to it.count) }, "elementPlace" to a.elementPlace, "elementText" to a.elementText, "elementTextCount" to a.elementTextCount, "elementTextDigest" to a.elementTextDigest, "elementKind" to a.elementKind, "elementWindow" to a.elementWindow, "elementUnplaced" to a.elementUnplaced, "elementId" to a.elementId) },
        "a11yCompleted" to result.a11yCompleted,
        "a11yChecksRun" to result.a11yChecksRun,
        "textContrast" to result.textContrast?.let { c ->
            linkedMapOf(
                "texts" to c.texts.map { t -> linkedMapOf("text" to t.text, "element" to t.element, "window" to t.window, "inactive" to t.inactive, "sizeSp" to t.sizeSp, "bold" to t.bold, "weightKnown" to t.weightKnown, "foreground" to t.foreground, "background" to t.background, "ratio" to t.ratio, "elementName" to t.elementName?.let { linkedMapOf("name" to it.name, "count" to it.count, "texts" to it.texts) }, "outlinedRatio" to t.outlinedRatio) },
                "notVerified" to c.notVerified.map { t -> linkedMapOf("text" to t.text, "element" to t.element, "window" to t.window, "reason" to t.reason, "detail" to t.detail) },
                "strayPixels" to c.strayPixels,
                "elements" to c.elements.map { e -> linkedMapOf("text" to e.text, "count" to e.count, "measured" to e.measured, "digest" to e.digest, "outlined" to e.outlined) },
                "behindDim" to c.behindDim,
                "problem" to c.problem,
            )
        },
        "pseudoApplied" to result.pseudoApplied,
        "error" to result.error,
    ),
) + "\n"

/** A result as [resultJson] wrote it, read back from its parsed JSON object. */
fun resultFrom(json: Map<*, *>): RenderUnitResult {
    require(json["version"] == 1L) { "a result of another version: ${json["version"]}" }
    fun str(m: Map<*, *>, k: String) = m[k] as String
    fun strOrNull(m: Map<*, *>, k: String) = m[k] as String?
    val shot = json["screenshot"] as Map<*, *>?
    val verdict = shot?.get("roborazzi") as Map<*, *>?
    return RenderUnitResult(
        run = str(json, "run"), engine = str(json, "engine"), component = str(json, "component"), state = str(json, "state"),
        matrixKey = str(json, "matrixKey"),
        screenshot = shot?.let { s ->
            ScreenshotRecord(
                str(s, "path"),
                verdict?.let { v -> RoborazziVerdict(str(v, "type"), (v["diffPercentage"] as Number?)?.toDouble(), strOrNull(v, "golden"), strOrNull(v, "actual"), strOrNull(v, "compare")) },
            )
        },
        a11y = (json["a11y"] as List<*>?)?.map { e ->
            val a = e as Map<*, *>
            AtfResult(str(a, "check"), str(a, "type"), (a["id"] as Long).toInt(), str(a, "element"), a["elementOrAncestorNotEnabled"] as Boolean, a["elementAgainstScrollableEdge"] as Boolean, (a["elementFullSize"] as Map<*, *>?)?.let { FullSize((it["width"] as Long).toInt(), (it["height"] as Long).toInt(), it["cut"] as Boolean) }, str(a, "message"), (a["elementName"] as Map<*, *>?)?.let { ElementName(str(it, "name"), (it["count"] as Long).toInt()) }, (a["elementPlace"] as Long?)?.toInt(), strOrNull(a, "elementText"), (a["elementTextCount"] as Long?)?.toInt(), strOrNull(a, "elementTextDigest"), (a["elementWindow"] as Long).toInt(), strOrNull(a, "elementUnplaced"), (a["elementId"] as Long?)?.toInt(), str(a, "elementKind"))
        },
        a11yCompleted = json["a11yCompleted"] as Boolean?,
        a11yChecksRun = (json["a11yChecksRun"] as Long?)?.toInt(),
        textContrast = (json["textContrast"] as Map<*, *>?)?.let { c ->
            TextContrast(
                texts = (c["texts"] as List<*>).map { e ->
                    val t = e as Map<*, *>
                    MeasuredText(str(t, "text"), str(t, "element"), (t["window"] as Long).toInt(), t["inactive"] as Boolean, (t["sizeSp"] as Number).toDouble(), t["bold"] as Boolean, t["weightKnown"] as Boolean, str(t, "foreground"), str(t, "background"), (t["ratio"] as Number).toDouble(), (t["elementName"] as Map<*, *>?)?.let { TextName(str(it, "name"), (it["count"] as Long).toInt(), (it["texts"] as Long).toInt()) }, (t["outlinedRatio"] as Number?)?.toDouble())
                },
                notVerified = (c["notVerified"] as List<*>).map { e ->
                    val t = e as Map<*, *>
                    UnmeasuredText(str(t, "text"), str(t, "element"), (t["window"] as Long).toInt(), str(t, "reason"), str(t, "detail"))
                },
                strayPixels = (c["strayPixels"] as Long).toInt(),
                elements = (c["elements"] as List<*>).map { e -> (e as Map<*, *>).let { ElementText(str(it, "text"), (it["count"] as Long).toInt(), (it["measured"] as Long).toInt(), strOrNull(it, "digest"), (it["outlined"] as Number?)?.toDouble()) } },
                behindDim = (c["behindDim"] as Long).toInt(),
                problem = strOrNull(c, "problem"),
            )
        },
        pseudoApplied = json["pseudoApplied"] as Boolean?,
        error = strOrNull(json, "error"),
    )
}

/** Writes [result] at [resultFileName] under the run folder [dir]. */
fun writeResult(dir: File, result: RenderUnitResult) {
    writeWhole(File(dir, resultFileName(result.component, result.state, result.matrixKey)), resultJson(result).toByteArray(Charsets.UTF_8))
}

/** `planned-<uuid>.json`: the units this run of [engine] will render, as (component, state, matrixKey). */
fun plannedJson(run: String, engine: String, planned: List<Triple<String, String, String>>): String = jsonValue(
    linkedMapOf(
        "version" to 1, "run" to run, "engine" to engine,
        "planned" to planned.map { (c, s, k) -> linkedMapOf("component" to c, "state" to s, "matrixKey" to k) },
    ),
) + "\n"

/** `gallery-<uuid>.json`: the app's gallery entries, as (component, state). */
fun galleryJson(run: String, entries: List<Pair<String, String>>): String = jsonValue(
    linkedMapOf("version" to 1, "run" to run, "entries" to entries.map { (c, s) -> linkedMapOf("component" to c, "state" to s) }),
) + "\n"

/** Writes the plan and the gallery of a run at the top of its folder [dir], each under a fresh name. */
fun writeRunStart(dir: File, run: String, engine: String, planned: List<Triple<String, String, String>>, gallery: List<Pair<String, String>>) {
    val id = UUID.randomUUID()
    writeWhole(File(dir, "planned-$id.json"), plannedJson(run, engine, planned).toByteArray(Charsets.UTF_8))
    writeWhole(File(dir, "gallery-$id.json"), galleryJson(run, gallery).toByteArray(Charsets.UTF_8))
}

/**
 * Writes [bytes] at [file] so that a reader sees the whole file or none: to a hidden name in the same folder (not a
 * `.json`, so izzy-ds never reads it as a result), then renamed over [file].
 */
fun writeWhole(file: File, bytes: ByteArray) {
    val folder = checkNotNull(file.absoluteFile.parentFile) { "izzy-ds: $file has no folder" }
    Files.createDirectories(folder.toPath())
    val partial = File(folder, ".${file.name}.${UUID.randomUUID()}.partial")
    try {
        partial.writeBytes(bytes)
        Files.move(partial.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    } finally {
        partial.delete()
    }
}
