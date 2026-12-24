// The IZZY example's Android app (Plan 6). The kit comes from the copy izzy-ds installs at ../.izzy-ds/android
// (sync it with: UPDATE_EXAMPLE_KIT=1 npx vitest run test/examples/izzy-android-kit-sync.test.ts).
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

rootProject.name = "izzy-example"
include(":app")
