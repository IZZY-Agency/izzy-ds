package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtFile

// The shared rules-core tests parse through this engine's own parser: detekt 2.0.0-alpha.6, Kotlin 2.4.10.
fun parse(code: String): KtFile = dev.detekt.test.utils.compileContentForTest(code)
