// test input
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    id("agency.izzy.ds.android")
}

android {
    namespace = "agency.izzy.ds.multibrand"
    compileSdk = 37

    defaultConfig {
        applicationId = "agency.izzy.ds.multibrand"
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
    androidTestImplementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.material3)
}

izzyDs {
    tokensDir.set(layout.projectDirectory.dir("../../tokens-dist/android/kotlin"))
    renderMatrix.set(layout.projectDirectory.file("../../tokens-dist/android/izzy-ds-render-matrix.json"))
    previewPackages.set(listOf("agency.izzy.ds.multibrand"))
}
