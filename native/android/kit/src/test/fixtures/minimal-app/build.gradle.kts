// test input
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
    id("agency.izzy.ds.android")
}

android {
    namespace = "agency.izzy.ds.fixture"
    compileSdk = 37
    defaultConfig {
        applicationId = "agency.izzy.ds.fixture"
        minSdk = 26
        targetSdk = 37
    }
    buildFeatures {
        compose = true
    }
    lint {
        baseline = file("lint-baseline.xml")
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    // as Android Studio's Compose template has it: the instrumented tests' Compose versions come from the BOM too
    androidTestImplementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.activity:activity-compose:1.13.0")
}

izzyDs {
    tokensDir.set(layout.projectDirectory.dir("../tokens/kotlin"))
    renderMatrix.set(layout.projectDirectory.file("../tokens/izzy-ds-render-matrix.json"))
    previewPackages.set(listOf("agency.izzy.ds.fixture"))
}
