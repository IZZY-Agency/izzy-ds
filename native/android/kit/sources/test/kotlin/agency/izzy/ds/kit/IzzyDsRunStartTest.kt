package agency.izzy.ds.kit

import androidx.test.core.app.ApplicationProvider
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Writes a JVM run's plan and gallery list (Plan 6 Task 22). The kit adds this test to every JVM run's unit test task and
 * izzy-ds runs that task unfiltered, so a run that started leaves both whatever the number of previews it selects:
 * Roborazzi's parameterized preview test enters Robolectric's sandbox, where the app's gallery can be read, only per
 * preview, and with none selected never. Outside a run that keeps its results it does nothing.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class IzzyDsRunStartTest {
    @Test
    fun writesTheRunsPlanAndGallery() {
        IzzyDsPreviewTester.writeRunStartOfThisRun(ApplicationProvider.getApplicationContext())
    }
}
