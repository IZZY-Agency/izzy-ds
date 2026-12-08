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
