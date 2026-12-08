// test input: records the izzyds.* system properties the test JVM sees, for IzzyDsAndroidPluginTest to read.
package agency.izzy.ds.fixture

import java.io.File
import org.junit.Test

class SeenPropertiesTest {
    @Test
    fun record() {
        val seen = System.getProperties().stringPropertyNames().filter { it.startsWith("izzyds.") }.sorted()
        File("build/izzyds-seen.txt").apply { parentFile.mkdirs() }.writeText(seen.joinToString("") { "$it=${System.getProperty(it)}\n" })
    }
}
