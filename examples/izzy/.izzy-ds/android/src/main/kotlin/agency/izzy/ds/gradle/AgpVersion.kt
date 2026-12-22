package agency.izzy.ds.gradle

import com.android.build.api.AndroidPluginVersion
import org.gradle.api.GradleException

/**
 * The lowest Android Gradle plugin the kit works with: its Lint audit reads `SingleArtifact.LINT_XML_REPORT`, which the
 * 9.2.0 API is the first to have (the kit does not compile against 9.1.1). The kit calls no API of the Kotlin or Compose
 * compiler plugins, so it checks neither.
 */
private val LOWEST_AGP = AndroidPluginVersion(9, 2, 0)

/** P14: fails naming both versions on an older Android Gradle plugin or another major, whose APIs may differ. */
internal fun checkAgpVersion(modulePath: String, actual: AndroidPluginVersion) {
    if (actual.major == LOWEST_AGP.major && actual >= LOWEST_AGP) return
    throw GradleException(
        "izzy-ds needs the Android Gradle plugin ${LOWEST_AGP.version} or a later ${LOWEST_AGP.major}.x; " +
            "$modulePath applies ${actual.version}.",
    )
}
