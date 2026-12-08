package agency.izzy.ds.detekt

import io.gitlab.arturbosch.detekt.api.Config
import io.gitlab.arturbosch.detekt.api.Detektion
import io.gitlab.arturbosch.detekt.api.FileProcessListener
import io.gitlab.arturbosch.detekt.api.RuleSetProvider
import io.gitlab.arturbosch.detekt.test.TestConfig
import io.gitlab.arturbosch.detekt.test.lint
import io.github.detekt.test.utils.compileContentForTest
import org.jetbrains.kotlin.resolve.BindingContext
import java.nio.file.Files
import java.nio.file.Path
import java.util.ServiceLoader
import java.util.zip.ZipFile
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class IzzyDsRulesTest {
    private val ids = listOf("DsTokenUse", "DsRawValue", "DsHardcodedText", "DsUnparsableSource")

    @Test
    fun `the provider is found as a service and holds the four rules in order`() {
        val provider = ServiceLoader.load(RuleSetProvider::class.java).single { it.ruleSetId == "IzzyDs" }
        assertTrue(provider is IzzyDsRuleSetProvider)
        assertEquals(ids, provider.instance(Config.empty).rules.map { it.ruleId })
    }

    @Test
    fun `DsRawValue reports a raw dp with the izzy-ds message suffix`() {
        val findings = DsRawValue(Config.empty).lint("val g = 13.dp // test input")
        assertEquals(1, findings.size)
        assertTrue(findings.single().message.contains("[izzy-ds:symbol="), findings.single().message)
        assertEquals("DsRawValue", findings.single().id)
    }

    @Test
    fun `DsTokenUse accepts a registry symbol read from its config`() {
        val rule = DsTokenUse(TestConfig("registrySymbols" to listOf("DsSpace.inlineMd")))
        assertEquals(emptyList(), rule.lint("fun A() { Modifier.padding(DsSpace.inlineMd) } // test input"))
        val bare = DsTokenUse(Config.empty).lint("fun A() { Modifier.padding(DsSpace.inlineMd) } // test input")
        assertEquals(listOf("DsTokenUse"), bare.map { it.id })
    }

    @Test
    fun `DsHardcodedText and DsUnparsableSource report through the wrapper`() {
        assertEquals(listOf("DsHardcodedText"), DsHardcodedText(Config.empty).lint("fun A() { Text(\"Hello\") } // test input").map { it.id })
        assertEquals(listOf("DsUnparsableSource"), DsUnparsableSource(Config.empty).lint("fun a( { // test input").map { it.id })
    }

    @Test
    fun `the analysed-files listener is found as a service`() {
        val listener = ServiceLoader.load(FileProcessListener::class.java).single { it is AnalysedFilesListener }
        assertEquals("IzzyDsAnalysedFiles", listener.id)
    }

    @Test
    fun `the listener writes only the files every kit rule ran on, to the path in its config`() {
        val dir = Files.createTempDirectory("izzy-ds-analysed")
        val out = dir.resolve("v1-0000.files.json")
        val listener = AnalysedFilesListener()
        listener.init(TestConfig("analysedFilesReport" to out.toString())) // TestConfig.subConfig returns itself
        val all = compileContentForTest("val a = 1 // test input", "All.kt")
        val some = compileContentForTest("val b = 2 // test input", "Some.kt")
        listener.onStart(listOf(all, some), BindingContext.EMPTY)
        IzzyDsRuleSetProvider().instance(Config.empty).rules.forEach { it.lint(all) }
        DsRawValue(Config.empty).lint(some)
        listOf(all, some).forEach { listener.onProcessComplete(it, emptyMap(), BindingContext.EMPTY) }
        listener.onFinish(listOf(all, some), EmptyDetektion, BindingContext.EMPTY)
        val text = Files.readString(out)
        assertTrue(text.startsWith("{\"version\":1,\"engine\":\"detekt-v1\",\"rules\":[\"DsTokenUse\",\"DsRawValue\",\"DsHardcodedText\",\"DsUnparsableSource\"],\"files\":["), text)
        assertTrue(text.contains("All.kt\""), text)
        assertTrue(!text.contains("Some.kt"), text)
        assertEquals(listOf("v1-0000.files.json"), Files.list(dir).map { it.fileName.toString() }.toList())
    }

    @Test
    fun `an inactive rule does not count as run`() {
        val listener = AnalysedFilesListener()
        val out = Files.createTempDirectory("izzy-ds-analysed").resolve("x.json")
        listener.init(TestConfig("analysedFilesReport" to out.toString())) // TestConfig.subConfig returns itself
        val file = compileContentForTest("val a = 1 // test input", "Off.kt")
        listener.onStart(listOf(file), BindingContext.EMPTY)
        IzzyDsRuleSetProvider().instance(Config.empty).rules.filter { it.ruleId != "DsRawValue" }.forEach { it.lint(file) }
        DsRawValue(TestConfig("active" to false)).lint(file)
        listener.onProcessComplete(file, emptyMap(), BindingContext.EMPTY)
        listener.onFinish(listOf(file), EmptyDetektion, BindingContext.EMPTY)
        assertTrue(Files.readString(out).endsWith("\"files\":[]}\n"))
    }

    @Test
    fun `a file detekt did not finish is not listed, even when every rule was given it`() {
        val listener = AnalysedFilesListener()
        val out = Files.createTempDirectory("izzy-ds-analysed").resolve("x.json")
        listener.init(TestConfig("analysedFilesReport" to out.toString())) // TestConfig.subConfig returns itself
        val file = compileContentForTest("val a = 1 // test input", "Unfinished.kt")
        listener.onStart(listOf(file), BindingContext.EMPTY)
        IzzyDsRuleSetProvider().instance(Config.empty).rules.forEach { it.lint(file) }
        listener.onFinish(listOf(file), EmptyDetektion, BindingContext.EMPTY)
        assertTrue(Files.readString(out).endsWith("\"files\":[]}\n"))
    }

    @Test
    fun `a config without the list path fails the listener's init`() {
        val e = kotlin.test.assertFailsWith<IllegalStateException> { AnalysedFilesListener().init(Config.empty) }
        assertEquals(agency.izzy.ds.rules.NO_TARGET, e.message)
    }

    @Test
    fun `the JAR holds only the kit's classes, its services and its config`() {
        val jar = Path.of(System.getProperty("izzyds.jar"))
        val names = ZipFile(jar.toFile()).use { zip -> zip.entries().toList().map { it.name } }
        val foreign = names.filter { n -> listOf("kotlin/", "io/gitlab/", "io/github/", "org/jetbrains/", "com/intellij/", "dev/detekt/").any(n::startsWith) }
        assertEquals(emptyList(), foreign)
        assertTrue("META-INF/services/io.gitlab.arturbosch.detekt.api.RuleSetProvider" in names)
        assertTrue("META-INF/services/io.gitlab.arturbosch.detekt.api.FileProcessListener" in names)
        assertTrue("config/config.yml" in names)
        assertTrue(names.all { n -> n in setOf("agency/", "agency/izzy/") || n.startsWith("agency/izzy/ds/") || n.startsWith("META-INF/") || n == "config/" || n == "config/config.yml" }, names.toString())
    }
}

private object EmptyDetektion : Detektion {
    override val findings = emptyMap<String, List<io.gitlab.arturbosch.detekt.api.Finding>>()
    override val notifications = emptyList<io.gitlab.arturbosch.detekt.api.Notification>()
    override val metrics = emptyList<io.gitlab.arturbosch.detekt.api.ProjectMetric>()
    override fun <V> getData(key: org.jetbrains.kotlin.com.intellij.openapi.util.Key<V>): V? = null
    override fun <V> addData(key: org.jetbrains.kotlin.com.intellij.openapi.util.Key<V>, value: V) = Unit
    override fun add(notification: io.gitlab.arturbosch.detekt.api.Notification) = Unit
    override fun add(projectMetric: io.gitlab.arturbosch.detekt.api.ProjectMetric) = Unit
}
