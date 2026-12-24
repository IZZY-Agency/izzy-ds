// The izzy-ds Android kit: the Gradle plugin `agency.izzy.ds.android` and the sources it adds to an app's debug and test
// source sets. An app includes this folder as a build from its own settings (`pluginManagement { includeBuild(...) }`);
// gradle/libs.versions.toml beside this file is rendered by izzy-ds from its compat.json.
pluginManagement {
    repositories {
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

rootProject.name = "izzy-ds-android-kit"
