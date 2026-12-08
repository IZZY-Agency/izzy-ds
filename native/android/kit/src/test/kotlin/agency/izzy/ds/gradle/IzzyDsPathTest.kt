package agency.izzy.ds.gradle

import java.io.File
import java.net.URI
import java.nio.file.FileSystems
import java.nio.file.Paths
import java.util.zip.ZipOutputStream
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** How the kit prints a path (diagnostics, configuration errors). The folder names are test inputs. */
class IzzyDsPathTest {
    @get:Rule val temp = TemporaryFolder()

    @Test
    fun aPathOnTheSameRootIsRelative() {
        val module = temp.newFolder("app").toPath()
        assertEquals("../tokens", IzzyDsAndroidPlugin.pathFrom(module, module.resolve("../tokens")))
    }

    /**
     * P16. A second drive letter exists only on Windows; the file system of a zip file is a real second root on any
     * system, and `Path.relativize` refuses it the same way (IllegalArgumentException).
     */
    @Test
    fun aPathOnAnotherRootIsAbsoluteAndNormalised() {
        val zip = File(temp.root, "other.zip")
        ZipOutputStream(zip.outputStream()).close()
        FileSystems.newFileSystem(URI.create("jar:${zip.toURI()}"), emptyMap<String, Any>()).use { other ->
            assertEquals("/design/tokens", IzzyDsAndroidPlugin.pathFrom(Paths.get("").toAbsolutePath(), other.getPath("/design/x/../tokens")))
        }
    }
}
