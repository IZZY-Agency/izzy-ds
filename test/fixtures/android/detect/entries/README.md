# Detection entries: real project templates (Plan 6 Task 11)

Each folder holds the Gradle files, byte for byte, of a template that writes an Android app. Detection must claim only a
Jetpack Compose app, so every template whose app is not a Compose app must read as "not Android" here, or `init` in
such a repository would stop with the Android install's refusal. Only the Gradle files are kept (detection reads
nothing else), whitespace included: the trailing space on line 4 of `capacitor/android/build.gradle` is the source's own.
Files from these sources, each at the commit named:

| Folder | Source | Commit | Files | Compose app |
|---|---|---|---|---|
| `react-native/android` | github.com/react-native-community/template, `template/android/` | `a8b75e9afed99d8031fe3df719b6da8f5cb8f747` | `settings.gradle`, `build.gradle`, `app/build.gradle` | no |
| `flutter/android` | github.com/flutter/flutter, `packages/flutter_tools/templates/app/android.tmpl/` and `android-kotlin.tmpl/` | `77634ede987b8e8beabede441f24f3bb7e1c8d5a` | `settings.gradle.kts.tmpl`, `build.gradle.kts.tmpl`, `app/build.gradle.kts.tmpl` | no |
| `capacitor/android` | github.com/ionic-team/capacitor, `android-template/` | `6bc14ad4072685cbff4d5433e742cbac726f7ab2` | `settings.gradle`, `build.gradle`, `app/build.gradle`, `variables.gradle` | no |
| `architecture-template/android` | github.com/android/architecture-templates, branch `base` (Android's own Compose app template) | `5467a8dcca30a81b4e31fda5863dd6c65836de0d` | `settings.gradle.kts`, `build.gradle.kts`, `app/build.gradle.kts`, `gradle/libs.versions.toml` | yes |

Flutter's files are templates: `flutter create` fills `{{androidIdentifier}}`, `{{agpVersion}}` and `{{kotlinVersion}}`.
They are filled here as it would, with `com.example.flutter_app` and the template versions of that commit's
`packages/flutter_tools/lib/src/android/gradle_utils.dart` (`templateAndroidGradlePluginVersion` 9.3.1,
`templateKotlinGradlePluginVersion` 2.4.20), and the `.tmpl` suffix is dropped. Nothing else was changed.

Android Studio's own New Project wizard writes its files from Kotlin code inside the IDE, not from a template file that
can be pinned; the Android Studio shape is `test/fixtures/android/install-app` (hand-written from that shape, see its
README), which detection must also claim.
