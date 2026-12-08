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
