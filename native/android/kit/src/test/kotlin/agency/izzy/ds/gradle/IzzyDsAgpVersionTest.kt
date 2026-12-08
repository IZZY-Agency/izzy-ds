package agency.izzy.ds.gradle

import com.android.build.api.AndroidPluginVersion
import org.gradle.api.GradleException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/**
 * P14, the boundaries of the rule. The versions are test inputs: no Android Gradle plugin 10 is published, so the other
 * major cannot be run (a real below-floor build is in IzzyDsInstallShapeTest).
 */
class IzzyDsAgpVersionTest {
    @Test
    fun theLowestVersionAndLaterNinesPass() {
        for (version in listOf(AndroidPluginVersion(9, 2, 0), AndroidPluginVersion(9, 4, 1), AndroidPluginVersion(9, 9))) {
            checkAgpVersion(":app", version)
        }
    }

    @Test
    fun anOlderNineAPreviewOfTheLowestAndAnotherMajorFail() {
        for (version in listOf(
            AndroidPluginVersion(9, 1, 1), AndroidPluginVersion(9, 2, 0).rc(1), AndroidPluginVersion(8, 13, 2),
            AndroidPluginVersion(10, 0, 0).alpha(1), AndroidPluginVersion(10, 0, 0),
        )) {
            val failure = assertThrows(version.version, GradleException::class.java) { checkAgpVersion(":app", version) }
            assertEquals(
                "izzy-ds needs the Android Gradle plugin 9.2.0 or a later 9.x; :app applies ${version.version}.",
                failure.message,
            )
        }
    }
}
