import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// The plugin is compiled against the Android Gradle plugin's public API only (an app brings AGP itself) and carries the
// Roborazzi Gradle plugin, which it applies to the app. Versions come from gradle/libs.versions.toml.
plugins {
    `kotlin-dsl`
}

group = "agency.izzy.ds"

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}
kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
    }
}

gradlePlugin {
    plugins {
        create("izzyDsAndroid") {
            id = "agency.izzy.ds.android"
            implementationClass = "agency.izzy.ds.gradle.IzzyDsAndroidPlugin"
        }
    }
}

// The plugins the test fixtures apply without a version: they share the plugin's class loader through TestKit's
// plugin classpath, so the kit's compileOnly AGP API and the AGP the fixtures run are the same classes.
val fixturePlugins = configurations.create("fixturePlugins") {
    isCanBeConsumed = false
}

dependencies {
    compileOnly(libs.android.gradle.plugin.api)
    // Preferred, not required: a project that declares Roborazzi itself keeps its version in every build (P04); a run
    // checks that version (RunModes.kt). It is still on the classpath of whatever project requests the kit, so the kit is
    // requested only by the modules that use it: from a parent project it makes Gradle refuse a child's versioned request
    // (K01, IzzyDsInstallShapeTest).
    implementation(libs.roborazzi.gradle.plugin.get().module.toString()) {
        version { prefer(libs.versions.roborazzi.get()) }
    }

    testImplementation(libs.junit)
    testImplementation(libs.android.gradle.plugin.api)
    fixturePlugins("com.android.tools.build:gradle:${libs.versions.android.gradle.plugin.api.get()}")
    fixturePlugins("org.jetbrains.kotlin:kotlin-gradle-plugin:${libs.versions.kotlin.get()}")
    fixturePlugins("org.jetbrains.kotlin:compose-compiler-gradle-plugin:${libs.versions.kotlin.get()}")
    // The detekt Gradle plugins of both engines (Global Constraints, detekt engines); they reach into AGP and KGP classes.
    fixturePlugins("io.gitlab.arturbosch.detekt:detekt-gradle-plugin:1.23.8")
    fixturePlugins("dev.detekt:detekt-gradle-plugin:2.0.0-alpha.6")
}

tasks.pluginUnderTestMetadata {
    pluginClasspath.from(fixturePlugins)
}

// What the plugin adds to an app, read at run time from a resource: each library's coordinates, and where the kit's
// injected sources are (this folder, which the app includes as a build).
abstract class WriteKitProperties : DefaultTask() {
    @get:Input abstract val entries: MapProperty<String, String>
    @get:OutputDirectory abstract val outputDir: DirectoryProperty

    @TaskAction
    fun write() {
        val file = outputDir.file("agency/izzy/ds/gradle/izzy-ds-kit.properties").get().asFile
        file.parentFile.mkdirs()
        file.writeText(entries.get().toSortedMap().entries.joinToString("") { (k, v) -> "$k=${v.replace("\\", "\\\\")}\n" })
    }
}

val kitProperties = tasks.register<WriteKitProperties>("writeKitProperties") {
    val catalog = versionCatalogs.named("libs")
    for (key in listOf(
        "roborazzi", "roborazzi-compose", "roborazzi-compose-preview-scanner-support", "composable-preview-scanner",
        "robolectric", "accessibility-test-framework", "junit", "androidx-test-ext-junit", "androidx-test-runner",
        "androidx-test-services", "androidx-activity-compose", "compose-lint-checks",
    )) {
        val lib = catalog.findLibrary(key).get()
        entries.put("lib.$key", lib.map { "${it.module.group}:${it.module.name}:${it.versionConstraint.requiredVersion}" })
    }
    entries.put("kitDir", layout.projectDirectory.asFile.absolutePath)
    outputDir = layout.buildDirectory.dir("generated/izzy-ds-kit")
}
sourceSets.main {
    resources.srcDir(kitProperties)
}

// The fixture builds write in two places under build/ (P21):
// - build/fixture-runs/, one copy of a fixture project and its build outputs per case; a few hundred MB after the suite.
//   It is removed when the test task ends, passed or failed. To diagnose a failure keep it:
//   `test --rerun -Pizzyds.kitTest.keep=true`.
// - build/testkit/, the Gradle user home of the fixture builds (downloaded dependencies and Gradle's caches, among them
//   the older Android Gradle and Roborazzi plugins of the version tests). About 2 GB after one run from a clean build/;
//   Gradle's artifact transforms in it grow with further runs (4.8 GB after about ten). It is kept, so the next run
//   downloads nothing; `clean` removes it.
// The fixture builds run in TestKit's own Gradle daemons, which TestKit stops when the test JVM ends; they and the Kotlin
// compile daemons they start were gone within 20 seconds of the build's end (measured on macOS, 2026-12-08).
val keepFixtureRuns = providers.gradleProperty("izzyds.kitTest.keep").map { it.toBoolean() }.orElse(false)
val cleanFixtureRuns = tasks.register<Delete>("cleanFixtureRuns") {
    val keep = keepFixtureRuns
    delete(layout.buildDirectory.dir("fixture-runs"))
    onlyIf("-Pizzyds.kitTest.keep=true keeps the fixture runs") { !keep.get() }
}

tasks.test {
    // Each fixture build runs in a TestKit Gradle of its own under build/; it needs the Android SDK (ANDROID_HOME).
    finalizedBy(cleanFixtureRuns)
    systemProperty("izzyds.kitTest.kitDir", layout.projectDirectory.asFile.absolutePath)
    systemProperty("izzyds.kitTest.fixtures", layout.projectDirectory.dir("src/test/fixtures").asFile.absolutePath)
    systemProperty("izzyds.kitTest.work", layout.buildDirectory.dir("fixture-runs").get().asFile.absolutePath)
    systemProperty("izzyds.kitTest.testKitDir", layout.buildDirectory.dir("testkit").get().asFile.absolutePath)
    // The same property switches on the long tests (twenty consecutive Lint audits).
    systemProperty("izzyds.kitTest.keep", keepFixtureRuns.get())
    // Whether there is an SDK and which one decides whether the fixtures run or are skipped, and what they build against:
    // both are inputs, so a result without an SDK, or with another one, is never reused (`environment` is no input).
    val androidSdk = providers.environmentVariable("ANDROID_HOME").orElse("")
    inputs.property("androidSdkLocation", androidSdk)
    inputs.property("androidSdkPresent", androidSdk.map { it.isNotEmpty() && File(it).isDirectory })
    environment("ANDROID_HOME", androidSdk.get())
    inputs.dir("src/test/fixtures")
    maxParallelForks = 1
    testLogging {
        events("passed", "skipped", "failed")
        showStandardStreams = false
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}
