#!/usr/bin/env bash
# Builds what the npm package ships for iOS into native-dist/ios/ (Plan 5 Task 4):
#   izzy-ds-swift-check   the Swift checker, universal (arm64 + x86_64), built from this checkout
#   rules.json            native/ios/rules.json
#   IzzyDSTestKit/        the files git tracks under native/ios/IzzyDSTestKit, without Tests/
# and then records every native file's digest in native-dist/manifest.json.
#
#   scripts/build-native-ios.sh                 build and write the manifest
#   scripts/build-native-ios.sh --no-manifest   write only under native-dist/ios/ (CI's native jobs; the release's pack
#                                               job writes the manifest)
#
# macOS with Xcode only; DEVELOPER_DIR picks the Xcode. It DELETES native-dist/ios first, so that a file removed from
# the kit does not linger. That folder is always the one of the repository this script is in, never one named by the
# caller, the working directory or the environment, and a symbolic link on the way to it is refused.
set -euo pipefail

die() {
  printf 'build-native-ios: %s\n' "$1" >&2
  exit "${2:-1}"
}

manifest=yes
if [ "$#" -eq 1 ] && [ "$1" = '--no-manifest' ]; then
  manifest=no
elif [ "$#" -ne 0 ]; then
  die 'usage: scripts/build-native-ios.sh [--no-manifest]' 2
fi

[ "$(uname -s)" = 'Darwin' ] || die 'building the iOS checker needs macOS with Xcode; nothing was changed'

self="${BASH_SOURCE[0]}"
[ ! -L "$self" ] || die "$self is a symbolic link; run the script from its own place in the repository"
unset CDPATH # with it set, cd could enter a folder of the same name somewhere else
root="$(cd -P -- "$(dirname -- "$self")/.." && pwd -P)"
checker="$root/native/ios/IzzyDSSwiftCheck"
[ -f "$checker/Package.swift" ] && [ -f "$root/scripts/write-native-manifest.mjs" ] || die "$root is not the izzy-ds repository"

out="$root/native-dist/ios"
for dir in "$root/native-dist" "$out"; do
  [ ! -L "$dir" ] || die "$dir is a symbolic link; remove it, the build only writes into real folders"
done
rm -rf -- "$out"

# One build per architecture, each in its own scratch folder: sharing one, the second build overwrites the first.
binaries=()
for arch in arm64 x86_64; do
  build=(swift build -c release --package-path "$checker" --triple "$arch-apple-macosx14.0"
    --scratch-path "$checker/.build-$arch" --only-use-versions-from-resolved-file)
  "${build[@]}" --product izzy-ds-swift-check
  bin_path="$("${build[@]}" --show-bin-path)"
  binaries+=("$bin_path/izzy-ds-swift-check")
done

mkdir -p -- "$out"
lipo -create -output "$out/izzy-ds-swift-check" "${binaries[@]}"
cp -- "$root/native/ios/rules.json" "$out/rules.json"

# The kit is copied from git's list of its files, so nothing untracked or ignored can ship.
kit='native/ios/IzzyDSTestKit'
git -C "$root" ls-files -z -- "$kit" | while IFS= read -r -d '' file; do
  case "$file" in "$kit"/Tests/*) continue ;; esac
  [ -f "$root/$file" ] && [ ! -L "$root/$file" ] || die "$file is not a regular file"
  target="$out/IzzyDSTestKit/${file#"$kit"/}"
  mkdir -p -- "$(dirname -- "$target")"
  cp -- "$root/$file" "$target"
done
[ -f "$out/IzzyDSTestKit/Package.swift" ] || die "git lists no $kit/Package.swift"

if [ "$manifest" = yes ]; then
  node "$root/scripts/write-native-manifest.mjs"
fi
