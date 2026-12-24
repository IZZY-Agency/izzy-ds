// test input: the kit is the copy izzy-ds's install creates at ../.izzy-ds/android
pluginManagement {
    includeBuild("../.izzy-ds/android")
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "multi-brand"
include(":app")
