# install-app-groovy: the Groovy form of the install fixture (Plan 6 Task 11)

The same app as `../install-app`, with Groovy build files (`settings.gradle`, `build.gradle`, `app/build.gradle`), single
quoted strings and no version catalog. Written by hand; a real `gradle help` accepted it as it is (Gradle 9.7.1, Android
Gradle plugin 9.4.1), and `install.real.slow.test.ts` installs the kit into a copy and runs `:app:izzyDsDiagnostics`.
