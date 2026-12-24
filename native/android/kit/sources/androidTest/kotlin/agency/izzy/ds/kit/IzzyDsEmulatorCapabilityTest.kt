package agency.izzy.ds.kit

import androidx.activity.ComponentActivity
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.accessibility.enableAccessibilityChecks
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.tryPerformAccessibilityChecks
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What the emulator really does, kept as a regression test (Plan 6 Task 20): Compose's accessibility checks hand every
 * ATF result to the validator's listener without failing the test, and a test-storage file reaches the host.
 */
@RunWith(AndroidJUnit4::class)
class IzzyDsEmulatorCapabilityTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun listenerGetsEveryResultAndTheFileReachesTheHost() {
        val collected = mutableListOf<AtfResult>()
        compose.enableAccessibilityChecks(izzyValidator(collected))
        compose.setContent { Box(Modifier.size(30.dp).clickable {}) } // test input

        // An exception here fails the test: that is the "failing early" this test rules out.
        compose.onRoot().tryPerformAccessibilityChecks()

        assertTrue(
            "a 30 dp clickable box gives a TouchTargetSizeCheck ERROR, saw $collected",
            collected.any { it.check == "TouchTargetSizeCheck" && it.type == "ERROR" },
        )
        val results = JSONArray()
        for (r in collected) {
            results.put(JSONObject().put("check", r.check).put("type", r.type).put("id", r.id).put("element", r.element).put("elementOrAncestorNotEnabled", r.elementOrAncestorNotEnabled).put("elementAgainstScrollableEdge", r.elementAgainstScrollableEdge).put("elementFullSize", r.elementFullSize?.let { JSONObject().put("width", it.width).put("height", it.height).put("cut", it.cut) } ?: JSONObject.NULL).put("message", r.message))
        }
        writeTestOutput("izzy-ds/capability.json", JSONObject().put("results", results).toString(2).toByteArray())
    }
}
