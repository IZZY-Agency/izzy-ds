pluginManagement {
    // The Kotlin plugin and its marker are on Maven Central; it is the only repository.
    repositories {
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        mavenCentral()
    }
}

rootProject.name = "izzy-ds-android"

// detekt 1.23.8 engine: rules-core compiled against kotlin-compiler-embeddable 2.0.21 PSI.
include(":detekt-v1")

// detekt 2.0.0-alpha.6 engine: the same rules-core compiled against kotlin-compiler 2.4.10 PSI (com.intellij).
include(":detekt-v2")
