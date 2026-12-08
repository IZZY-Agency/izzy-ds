package agency.izzy.ds.gradle

import java.io.File
import org.gradle.testkit.runner.TaskOutcome
import org.junit.Assert.assertEquals
import org.junit.Test

/** The gallery activity (P07, P17), through the Robolectric test in src/test/fixtures/gallery (a test input). */
class IzzyDsGalleryTest : KitFixtureTest() {
    @Test
    fun theGalleryChecksAllFourSelectorsAndNeverInitialisesAWrongClass() {
        val app = fixture("minimal-app", "gallery")
        File(fixtures, "gallery/app").copyRecursively(app, overwrite = true)
        File(fixtures, "gallery/tokens").copyRecursively(File(app, "../tokens"), overwrite = true)
        val test = ":testDebugUnitTest"
        val result = build(app, test, "--tests", "agency.izzy.ds.fixture.GalleryActivityTest", "-Pizzyds.run=g1")
        assertEquals(TaskOutcome.SUCCESS, result.task(test)?.outcome)
        val xml = File(app, "build/test-results/testDebugUnitTest/TEST-agency.izzy.ds.fixture.GalleryActivityTest.xml").readText()
        assertEquals("tests=\"7\"", Regex("tests=\"\\d+\"").find(xml)?.value)
    }
}
