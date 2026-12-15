import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion

// The detekt 2.0.0-alpha.6 engine. rules-core is plain source shared by every engine; here it is compiled against
// kotlin-compiler 2.4.10, whose PSI lives in com.intellij (psi-intellij).
plugins {
    alias(libs.plugins.kotlin.jvm)
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
        apiVersion = KotlinVersion.KOTLIN_2_4
        languageVersion = KotlinVersion.KOTLIN_2_4
    }
    sourceSets {
        main {
            kotlin.srcDir("../rules-core/src/main/kotlin")
            kotlin.srcDir("../rules-core/psi-intellij")
        }
        test {
            kotlin.srcDir("../rules-core/src/test/kotlin")
        }
    }
}

dependencies {
    // detekt 2.0.0-alpha.6 provides these at run time; brings kotlin-compiler and kotlin-stdlib 2.4.10.
    compileOnly(libs.detekt.v2.api)

    testImplementation(libs.detekt.v2.test)
    testImplementation(libs.detekt.v2.testutils)
    testImplementation(libs.kotlin.v2.stdlib)
    testImplementation(libs.kotlin.v2.testjunit5)
    testImplementation(libs.junit.jupiter)
    testRuntimeOnly(libs.junit.platform.launcher)
}

// The Kotlin Gradle plugin requires related Java and Kotlin compile tasks to share a JVM target; the toolchain is 21.
tasks.withType<JavaCompile>().configureEach {
    options.release = 17
}

tasks.test {
    useJUnitPlatform()
}

// The v2 rules JAR the kit ships: only the kit's own classes, its service files and its default config (detekt and
// Kotlin are on the engine's class path), with fixed entry times and order so two builds give the same bytes.
tasks.jar {
    archiveFileName = "izzy-ds-detekt-rules-v2.jar"
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}

tasks.test {
    dependsOn(tasks.jar)
    systemProperty("izzyds.jar", tasks.jar.get().archiveFile.get().asFile.absolutePath)
}
