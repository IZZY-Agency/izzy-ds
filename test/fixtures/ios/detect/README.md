# Detection test inputs

Test inputs for `test/adapters/ios/detect.test.ts`. No app is built from them.

- `ios-app/ios/App.xcodeproj/project.pbxproj`: written by hand as the smallest project Xcode 27.0 opens: one
  application target `App` with a file-system-synchronized `App` group, `objectVersion = 77`, `SDKROOT = iphoneos`.
  Checked with `xcodebuild -list -project App.xcodeproj` (lists target and scheme `App`) and
  `xcodebuild -showBuildSettings` (`PLATFORM_NAME = iphoneos`), `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.
- `macos-app/mac/App.xcodeproj/project.pbxproj`: the same file with `SDKROOT = macosx` and `MACOSX_DEPLOYMENT_TARGET`;
  `xcodebuild -showBuildSettings` gives `PLATFORM_NAME = macosx`.
- `ios-package/`: a SwiftPM package with `platforms: [.iOS(.v17)]`; `swift package dump-package` reports platform `ios`
  version `17.0`.
- `multiplatform-app/app/App.xcodeproj/project.pbxproj`: `ios-app`'s file with its two `SDKROOT = iphoneos` lines
  replaced by the target SharedSettings of Xcode 27.0's own "Multiplatform Base" template
  (`Templates/Project Templates/MultiPlatform/Base/Multiplatform Base.xctemplate/TemplateInfo.plist`):
  `SDKROOT = auto`, `SUPPORTED_PLATFORMS = "iphoneos iphonesimulator macosx xros xrsimulator"`,
  `TARGETED_DEVICE_FAMILY = "1,2,7"`. Xcode has no command line that instantiates a template, so the settings were
  copied from it. `xcodebuild -list` lists target `App`; `xcodebuild -showBuildSettings` gives `SDKROOT = auto` and
  that `SUPPORTED_PLATFORMS`.
- `ios-app/ios/App/AppApp.swift` and `multiplatform-app/app/App/AppApp.swift`: copies of `entries/swiftui-app.swift`,
  so each project's folder holds a SwiftUI App (Task 11: detection needs one).

## entries/

The entry files of real app templates, each with one first line added that labels it a test input (a comment, which
the token scan ignores). Detection must count only the first (Plan 5 Task 11 ruling).

- `swiftui-app.swift`: Xcode 27.0's `Project Templates/Base/SwiftUI App Base.xctemplate/App.swift`, its file-header
  placeholder line dropped and `___PACKAGENAME:identifier___App` written as `AppApp` (a package named App).
- `uikit-appdelegate.swift`: Xcode 27.0's `Project Templates/MultiPlatform/Cross-Platform Base.xctemplate/AppDelegate.swift`,
  its file-header placeholder line dropped: `@main class AppDelegate: UIResponder, UIApplicationDelegate`.
- `react-native-appdelegate.swift`: react-native-community/template at 2858702eec721c63077e0bfb33f8eb68748f214f,
  `template/ios/HelloWorld/AppDelegate.swift` (MIT, Copyright (c) Meta Platforms, Inc. and affiliates).
- `flutter-appdelegate.swift`: flutter/flutter at cb7b7dfe86c77265e7ab50cbb0dba95d5d0d42a9,
  `packages/flutter_tools/templates/app/ios.tmpl/Runner/AppDelegate.swift` (BSD-3-Clause, Copyright 2014 The Flutter
  Authors).
- `expo-appdelegate.swift`: expo/expo at fcefa874f80577b1b4f8f41b3454f143e7f93de0,
  `templates/expo-template-bare-minimum/ios/HelloWorld/AppDelegate.swift` (MIT, Copyright (c) 2015-present 650
  Industries, Inc. (aka Expo)): `@main class AppDelegate: ExpoAppDelegate, …`.
- `capacitor-app.swift`: ionic-team/capacitor at cd933557e48d24effbd387a5eee98d3b06bee611,
  `ios-spm-template/App/App/App.swift` (MIT, Copyright (c) 2017-present Drifty Co.): a SwiftUI App that imports
  Capacitor and hosts its web view.
