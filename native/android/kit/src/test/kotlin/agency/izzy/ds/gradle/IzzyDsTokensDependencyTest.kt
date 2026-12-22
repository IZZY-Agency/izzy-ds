package agency.izzy.ds.gradle

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The generated tokens' compile dependency (issue #159): DsMatrix.kt imports ui-tooling-preview's @Preview and the kit
 * adds the tokens to every variant, so the kit gives every compile classpath that sees them the library, compile-only and
 * without a version (the app's Compose BOM picks it), and names what to add when nothing gives it a version.
 */
class IzzyDsTokensDependencyTest : KitFixtureTest() {
    @Test
    fun aReleaseBuildCompilesWithTheLibraryOnDebugImplementationOnly() {
        val app = fixture("minimal-app", "preview-debug-only") { deps(it, "debugImplementation(\"$PREVIEW\")") }
        build(app, ":compileReleaseKotlin", "--warning-mode=fail")
        // the configuration cache: stored, then reused
        build(app, ":compileReleaseKotlin", "--configuration-cache")
        val again = build(app, ":compileReleaseKotlin", "--configuration-cache").output
        assertTrue(again, again.contains("Reusing configuration cache."))
    }

    @Test
    fun everyCompileClasspathGetsTheLibraryAndNoRuntimeClasspath() {
        val app = fixture("minimal-app", "preview-undeclared")
        build(app, ":compileReleaseKotlin", ":compileDebugKotlin", "--warning-mode=fail")
        for (classpath in listOf("releaseUnitTestCompileClasspath", "debugUnitTestCompileClasspath", "debugAndroidTestCompileClasspath")) {
            assertTrue(classpath, resolved(app, classpath).any { it.startsWith("$PREVIEW:") })
        }
        assertFalse(resolved(app, "releaseRuntimeClasspath").any { it.startsWith("$PREVIEW:") })
    }

    @Test
    fun anAppWithTheLibraryOnImplementationKeepsIt() {
        val app = fixture("minimal-app", "preview-implementation") { deps(it, "implementation(\"$PREVIEW\")") }
        build(app, ":compileReleaseKotlin", "--warning-mode=fail")
        val versions = resolved(app, "releaseRuntimeClasspath").filter { it.startsWith("$PREVIEW:") }
        assertEquals(versions.toString(), 1, versions.size)
    }

    // Without a BOM the app's versioned Compose UI gives the library its version: androidx.compose.ui is an atomic group,
    // and ui's Gradle module metadata requires ui-tooling-preview at ui's own version.
    @Test
    fun withoutAComposeBomTheAppsComposeUiVersionGivesItsVersion() {
        val app = fixture("minimal-app", "preview-no-bom") { withoutBom(it) }
        build(app, ":compileReleaseKotlin", "--warning-mode=fail")
        assertTrue(resolved(app, "releaseCompileClasspath").contains("$PREVIEW:$COMPOSE_UI"))
    }

    // A BOM on debugImplementation only gives the release classpath no Compose version at all.
    @Test
    fun aComposeBomOnDebugOnlyGetsTheKitsMessageForRelease() {
        val app = fixture("minimal-app", "preview-debug-bom") {
            it.replace("    implementation(platform(\"$BOM\"))", "    debugImplementation(platform(\"$BOM\"))")
        }
        assertTrue(message(fail(app, ":compileReleaseKotlin").output))
        // the check runs at resolution, so a configuration-cache run gives it too, also the second time
        assertTrue(message(fail(app, ":compileReleaseKotlin", "--configuration-cache").output))
        assertTrue(message(fail(app, ":compileReleaseKotlin", "--configuration-cache").output))
    }

    private companion object {
        const val PREVIEW = "androidx.compose.ui:ui-tooling-preview"
        const val BOM = "androidx.compose:compose-bom:2026.09.00"
        // test inputs: the versions Compose BOM 2026.09.00 gives these libraries (the fixture's resolved release classpath)
        const val COMPOSE_UI = "1.12.1"
        const val COMPOSE_FOUNDATION = "1.12.1"

        fun deps(text: String, line: String) = text.replace("dependencies {\n", "dependencies {\n    $line\n")

        // The fixture with versions written out and no Compose BOM anywhere.
        fun withoutBom(text: String) = text
            .replace("    implementation(platform(\"$BOM\"))\n", "")
            .replace("    androidTestImplementation(platform(\"$BOM\"))\n", "")
            .replace("implementation(\"androidx.compose.ui:ui\")", "implementation(\"androidx.compose.ui:ui:$COMPOSE_UI\")")
            .replace("implementation(\"androidx.compose.foundation:foundation\")", "implementation(\"androidx.compose.foundation:foundation:$COMPOSE_FOUNDATION\")")
            .also { check(!it.contains("compose-bom")) { it } }

        fun message(out: String): Boolean {
            val ok = out.contains("izzy-ds adds $PREVIEW to the release compile classpath (releaseCompileClasspath) without a version") &&
                out.contains("typically the Compose BOM is on debugImplementation only. Put the Compose BOM on implementation, ") &&
                out.contains("implementation(platform(\"androidx.compose:compose-bom:<version>\")), or declare $PREVIEW with a version.")
            if (!ok) System.err.println(out)
            return ok
        }
    }
}
