package agency.izzy.ds.rules

import org.jetbrains.kotlin.psi.KtFile

// The shared rules-core tests parse through this engine's own parser: detekt 1.23.8, Kotlin 2.0.21.
fun parse(code: String): KtFile = io.github.detekt.test.utils.compileContentForTest(code)
