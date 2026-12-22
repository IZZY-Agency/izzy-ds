plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    id("agency.izzy.ds.android")
}

android {
    namespace = "agency.izzy.ds.example"
    compileSdk = 37

    defaultConfig {
        applicationId = "agency.izzy.ds.example"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "1.0"
    }

    buildFeatures {
        compose = true
    }
}

dependencies {
    implementation(platform(libs.androidx.compose.bom))
    // the instrumented tests' Compose versions come from the same BOM (the kit adds its test libraries unversioned)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.material3)
    // the previews (src/debug) use @Preview; the kit gives every variant ui-tooling-preview compile-only for the
    // generated DsMatrix.kt, so release ships none of it
    debugImplementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.core.ktx)
}

izzyDs {
    tokensDir.set(layout.projectDirectory.dir("../../tokens-dist/android/kotlin"))
    renderMatrix.set(layout.projectDirectory.file("../../tokens-dist/android/izzy-ds-render-matrix.json"))
    previewPackages.set(listOf("agency.izzy.ds.example"))
    packageDir.set(layout.projectDirectory.dir("../../web"))
}
