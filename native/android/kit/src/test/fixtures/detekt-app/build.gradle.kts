// test input
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("io.gitlab.arturbosch.detekt")
    id("agency.izzy.ds.android")
}

android {
    namespace = "agency.izzy.ds.fixture"
    compileSdk = 37
    defaultConfig {
        minSdk = 26
    }
}

izzyDs {
    tokensDir.set(layout.projectDirectory.dir("../tokens/kotlin"))
    renderMatrix.set(layout.projectDirectory.file("../tokens/izzy-ds-render-matrix.json"))
    previewPackages.set(listOf("agency.izzy.ds.fixture"))
    packageDir.set(layout.projectDirectory.dir("../web"))
}
