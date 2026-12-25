package agency.izzy.ds.kit

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.res.Resources
import android.graphics.Rect
import android.graphics.Region
import android.os.Build
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.unit.LayoutDirection
import java.util.Locale

/*
 * What both engines find out about a unit in the same way: the settings it renders with, whether a pseudo-locale applied,
 * the locale ATF reads, the app's gallery, an error's text and which window has the input at a place.
 */

private const val CANARY = "izzy_ds_pseudo_canary"

/**
 * The settings a unit must render with to be [config]: all of a configuration but what the theme bridge gives. The locale
 * is what the configuration's qualifier stands for, which is what `@DsMatrix` gives `@Preview`: an Android qualifier
 * holds no extension, so `ar-EG-u-nu-latn`, `b+ar+EG`, renders as `ar-EG`. Locales are compared by language, script and
 * region: Robolectric 4.17 leaves a qualifier's variant out of the locale it renders with (`b+sl+IT+nedis` renders as
 * `sl-IT`). So two previews that differ only in a variant or an extension are not told apart here. That is safe: the
 * generator writes one preview per configuration, named by its key, and the key holds the full tag, which stays the
 * configuration's identity.
 */
internal fun settingsOf(config: MatrixConfig): Map<String, String> =
    settings(localeOf(config.qualifier), config.config.direction, config.fontScale.toFloat(), config.night)

/** The settings a composition renders with, from its `LocalConfiguration` and `LocalLayoutDirection`. */
internal fun settingsOf(seen: Configuration, direction: LayoutDirection): Map<String, String> = settings(
    seen.locales[0], if (direction == LayoutDirection.Rtl) "rtl" else "ltr", seen.fontScale,
    seen.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES,
)

/** What [seen] has where [config] needs something else ("locale en where <key> has fr"), or null when they agree. */
internal fun settingsProblem(config: MatrixConfig, seen: Map<String, String>): String? {
    val differs = settingsOf(config).filter { (setting, wanted) -> seen[setting] != wanted }
    if (differs.isEmpty()) return null
    return differs.entries.mapIndexed { i, (setting, wanted) -> "$setting ${seen[setting]} where ${if (i == 0) "${config.key} has" else "it has"} $wanted" }.joinToString()
}

/** The locale of a qualifier in either of its forms: `fr`, `fr-rCA` or `b+zh+Hant+TW`. */
internal fun localeOf(qualifier: String): Locale =
    Locale.forLanguageTag(if (qualifier.startsWith("b+")) qualifier.drop(2).replace('+', '-') else qualifier.replace("-r", "-"))

private fun settings(locale: Locale, direction: String, fontScale: Float, night: Boolean): Map<String, String> = mapOf(
    "locale" to listOf(locale.language, locale.script, locale.country).filter { it.isNotEmpty() }.joinToString("-"),
    "direction" to direction, "font scale" to fontScale.toString(), "night mode" to if (night) "on" else "off",
)

/** For a pseudo-locale key, whether [resources] of the app [packageName] resolved it (the kit's canary string); null otherwise. */
internal fun pseudoApplied(resources: Resources, packageName: String, locale: String): Boolean? {
    if (locale != "en-XA" && locale != "ar-XB") return null
    @Suppress("DiscouragedApi") // the app's R class is not known to the kit
    val id = resources.getIdentifier(CANARY, "string", packageName)
    if (id == 0) return false
    val seen = resources.getString(id)
    return if (locale == "en-XA") seen.startsWith("[") && seen.any { it.code > 0x7F } else seen.any { it == '\u202E' }
}

/**
 * Runs [block] with [locale] as the process's default. ATF reads the default locale to decide whether its English-only
 * link check (`LinkPurposeUnclearCheck`) runs, and neither engine's way of applying a configuration's locale sets it. The
 * earlier defaults (the general, the display and the format one) are put back afterwards.
 */
internal fun <T> withDefaultLocale(locale: Locale, block: () -> T): T {
    val prior = Locale.getDefault()
    val priorOf = Locale.Category.values().associateWith { Locale.getDefault(it) }
    try {
        Locale.setDefault(locale)
        return block()
    } finally {
        Locale.setDefault(prior) // sets the display and format defaults too, so theirs come after it
        for ((category, of) in priorOf) Locale.setDefault(category, of)
    }
}

/** The app's gallery entries: the object the gallery activity's `izzyds.gallery` meta-data names. */
internal fun galleryOf(app: Context): List<Pair<String, String>> {
    @Suppress("DEPRECATION") // the int-flags overload: Robolectric 4.17 lacks the ComponentInfoFlags one
    val info = app.packageManager.getActivityInfo(ComponentName(app, IzzyDsGalleryActivity::class.java), PackageManager.GET_META_DATA)
    val className = checkNotNull(info.metaData?.getString("izzyds.gallery")) { "izzy-ds: the gallery activity has no izzyds.gallery meta-data" }
    val (gallery, problem) = IzzyDsGalleryActivity.galleryFrom(className, app.classLoader)
    return checkNotNull(gallery) { "izzy-ds: $problem" }.entries.map { it.component to it.state }
}

/** A throwable as a result's `error`: its causes and where it was thrown. */
internal fun describe(t: Throwable): String {
    val causes = generateSequence(t) { it.cause }.take(4).joinToString(" <- ") { "${it::class.java.name}: ${it.message}" }
    val at = t.stackTrace.take(3).joinToString(" ", prefix = " at ") { "${it.className}.${it.methodName}:${it.lineNumber}" }
    return causes + at
}

/**
 * Whether a window with these params and this [frame] takes the input at [x], [y] of the screen from the windows under it:
 * the touches there and the keys. That is what makes a Dialog, Material's bottom sheet and a menu modal. A window that is not
 * focusable leaves the keys to those under it, so a control there still works; one that is not touchable takes no touch at
 * all. Beside its frame a window takes the touches where it is touch modal, and within it where its touchable [region] is,
 * in the window's own pixels: `null` for the whole of it, as where an app sets none (`AttachedSurfaceControl.setTouchableRegion`;
 * Android 15 cuts it out of a touch modal window too, `WindowState.getSurfaceTouchableRegion`).
 */
internal fun WindowManager.LayoutParams.takesInputAt(x: Int, y: Int, frame: Rect, region: Region?): Boolean = when {
    (flags and (WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)) != 0 -> false
    !frame.contains(x, y) -> (flags and WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL) == 0
    else -> region == null || region.contains(x - frame.left, y - frame.top)
}

/** The part of a window that takes touches, `null` for the whole of it. No API reads back what `setTouchableRegion` was given: where it can't be read, the window is taken for one that takes none. */
internal fun touchableRegionOf(root: View): Region? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return null // no app can set one
    val surface = root.rootSurfaceControl ?: return null
    return try {
        surface.javaClass.getDeclaredField("mTouchableRegion").apply { isAccessible = true }.get(surface) as Region?
    } catch (_: Exception) {
        Region()
    }
}
