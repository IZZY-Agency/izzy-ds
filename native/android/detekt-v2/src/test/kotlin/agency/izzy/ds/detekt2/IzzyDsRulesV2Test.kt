package agency.izzy.ds.detekt2

import dev.detekt.api.Config
import dev.detekt.api.Detektion
import dev.detekt.api.FileProcessListener
import dev.detekt.api.RuleSetProvider
import dev.detekt.test.TestConfig
import dev.detekt.test.lint
import dev.detekt.test.utils.compileContentForTest
import java.nio.file.Files
import java.nio.file.Path
import java.util.ServiceLoader
import java.util.zip.ZipFile
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class IzzyDsRulesV2Test {
    private val ids = listOf("DsTokenUse", "DsRawValue", "DsHardcodedText", "DsUnparsableSource")

    @Test
    fun `the provider is found as a service and keys the four rules by name in order`() {
        val provider = ServiceLoader.load(RuleSetProvider::class.java).single { it.ruleSetId.value == "IzzyDs" }
        assertTrue(provider is IzzyDsRuleSetProvider)
        assertEquals(ids, provider.instance().rules.keys.map { it.value })
    }

    @Test
    fun `DsRawValue reports a raw dp with the izzy-ds message suffix`() {
        val findings = DsRawValue(Config.empty).lint("val g = 13.dp // test input")
        assertEquals(1, findings.size)
        assertTrue(findings.single().message.contains("[izzy-ds:symbol="), findings.single().message)
    }

    @Test
    fun `DsTokenUse accepts a registry symbol read from its config`() {
        val code = "fun A() { Modifier.padding(DsSpace.inlineMd) } // test input"
        assertEquals(emptyList(), DsTokenUse(TestConfig("registrySymbols" to listOf("DsSpace.inlineMd"))).lint(code))
        assertEquals(1, DsTokenUse(Config.empty).lint(code).size)
    }

    @Test
    fun `DsHardcodedText and DsUnparsableSource report through the wrapper`() {
        assertEquals(1, DsHardcodedText(Config.empty).lint("fun A() { Text(\"Hello\") } // test input").size)
        assertEquals(1, DsUnparsableSource(Config.empty).lint("fun a( { // test input", compile = false).size)
    }

    @Test
    fun `the analysed-files listener is found as a service`() {
        val listener = ServiceLoader.load(FileProcessListener::class.java).single { it is AnalysedFilesListener }
        assertEquals("IzzyDsAnalysedFiles", listener.id)
    }

    @Test
    fun `the listener writes only the files every kit rule was built for, to the path in its config`() {
        val dir = Files.createTempDirectory("izzy-ds-analysed")
        val out = dir.resolve("v2-0000.files.json")
        val listener = AnalysedFilesListener()
        listener.configure(TestConfig("IzzyDs" to mapOf("analysedFilesReport" to out.toString())))
        val all = compileContentForTest("val a = 1 // test input", "All.kt")
        val some = compileContentForTest("val b = 2 // test input", "Some.kt")
        val outside = compileContentForTest("val c = 3 // test input", "Outside.kt")
        listener.onStart(listOf(all, some, outside))
        IzzyDsRuleSetProvider().instance() // builds each rule once with no file being processed: marks nothing
        listener.onProcess(all)
        IzzyDsRuleSetProvider().instance().rules.values.forEach { it(Config.empty) }
        listener.onProcessComplete(all, emptyList())
        listener.onProcess(some)
        DsRawValue(Config.empty)
        listener.onProcessComplete(some, emptyList())
        val unfinished = compileContentForTest("val d = 4 // test input", "Unfinished.kt")
        listener.onProcess(unfinished) // a rule that throws: detekt never reaches onProcessComplete
        IzzyDsRuleSetProvider().instance().rules.values.forEach { it(Config.empty) }
        AnalysedFilesListener.current.remove()
        DsRawValue(Config.empty); DsTokenUse(Config.empty); DsHardcodedText(Config.empty); DsUnparsableSource(Config.empty)
        listener.onFinish(listOf(all, some, outside, unfinished), Detektion(emptyList(), emptyList()))
        val text = Files.readString(out)
        assertTrue(text.startsWith("{\"version\":1,\"engine\":\"detekt-v2\",\"rules\":[\"DsTokenUse\",\"DsRawValue\",\"DsHardcodedText\",\"DsUnparsableSource\"],\"files\":["), text)
        assertTrue(text.contains("All.kt\""), text)
        assertTrue(!text.contains("Some.kt") && !text.contains("Outside.kt") && !text.contains("Unfinished.kt"), text)
        assertEquals(listOf("v2-0000.files.json"), Files.list(dir).map { it.fileName.toString() }.toList())
    }

    @Test
    fun `a config without the list path fails the listener's configuration`() {
        val e = kotlin.test.assertFailsWith<IllegalStateException> { AnalysedFilesListener().configure(Config.empty) }
        assertEquals(agency.izzy.ds.rules.NO_TARGET, e.message)
    }

    @Test
    fun `the JAR holds only the kit's classes, its services and its config`() {
        val jar = Path.of(System.getProperty("izzyds.jar"))
        val names = ZipFile(jar.toFile()).use { zip -> zip.entries().toList().map { it.name } }
        val foreign = names.filter { n -> listOf("kotlin/", "io/gitlab/", "io/github/", "org/jetbrains/", "com/intellij/", "dev/detekt/").any(n::startsWith) }
        assertEquals(emptyList(), foreign)
        assertTrue("META-INF/services/dev.detekt.api.RuleSetProvider" in names)
        assertTrue("META-INF/services/dev.detekt.api.FileProcessListener" in names)
        assertTrue("config/config.yml" in names)
        assertTrue(names.all { n -> n in setOf("agency/", "agency/izzy/") || n.startsWith("agency/izzy/ds/") || n.startsWith("META-INF/") || n == "config/" || n == "config/config.yml" }, names.toString())
    }
}
