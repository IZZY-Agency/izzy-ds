import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.dsl.KotlinVersion

// The detekt 1.23.8 engine. rules-core is plain source shared by every engine; here it is compiled against
// kotlin-compiler-embeddable 2.0.21, whose PSI lives in org.jetbrains.kotlin.com.intellij (psi-embeddable).
plugins {
    alias(libs.plugins.kotlin.jvm)
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
        apiVersion = KotlinVersion.KOTLIN_2_0
        languageVersion = KotlinVersion.KOTLIN_2_0
    }
    sourceSets {
        main {
            kotlin.srcDir("../rules-core/src/main/kotlin")
            kotlin.srcDir("../rules-core/psi-embeddable")
        }
        test {
            kotlin.srcDir("../rules-core/src/test/kotlin")
        }
    }
}

dependencies {
    // detekt 1.23.8 provides these at run time; brings kotlin-compiler-embeddable and kotlin-stdlib 2.0.21.
    compileOnly(libs.detekt.v1.api)

    testImplementation(libs.detekt.v1.test)
    testImplementation(libs.detekt.v1.testutils)
    testImplementation(libs.kotlin.v1.stdlib)
    testImplementation(libs.kotlin.v1.testjunit5)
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
