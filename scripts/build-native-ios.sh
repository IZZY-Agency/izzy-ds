#!/usr/bin/env bash
# Builds what the npm package ships for iOS into native-dist/ios/ (Plan 5 Task 4):
#   izzy-ds-swift-check   the Swift checker, universal (arm64 + x86_64), built from this checkout
#   rules.json            native/ios/rules.json
#   IzzyDSTestKit/        the files git tracks under native/ios/IzzyDSTestKit, without Tests/
# and then records every native file's digest in native-dist/manifest.json.
#
#   scripts/build-native-ios.sh                 build and write the manifest
#   scripts/build-native-ios.sh --no-manifest   leave the manifest alone (CI's native jobs; the release's pack job writes
#                                               it)
#   scripts/build-native-ios.sh --check         build nothing and write nothing: fail unless native-dist/ios/ holds what
#                                               a build of this checkout writes, as far as a machine without macOS can
#                                               tell (the release's pack job, on what it unpacked). Its work is in
#                                               check-native-ios.mjs; it needs git and Node, on any system
#
# In the repository a --no-manifest run writes under native-dist/ios/, and SwiftPM's build state under
# native/ios/IzzyDSSwiftCheck/.build-arm64/ and .build-x86_64/ (git ignores both; kept, so the next build is not a cold
# one). A run without the flag also writes native-dist/manifest.json. A run that fails leaves no native-dist/ios/.
#
# Building needs macOS with Xcode; DEVELOPER_DIR picks the Xcode. A build DELETES native-dist/ios first, so that a file removed from
# the kit does not linger. That folder is always the one of the repository this script is in, never one named by the
# caller, the working directory or the environment, and a symbolic link on the way to it is refused.
# Sourced, it would set options in the caller's shell and its failures would exit that shell: refuse first.
# Comparing the names is not enough: after `bash -c 'source "$0"' scripts/build-native-ios.sh`, bash 3.2 gives
# BASH_SOURCE[0] and $0 the same value. `return` succeeds only in a sourced file, and the subshell contains it.
if [ "${BASH_SOURCE[0]:-}" != "$0" ] || (return 0 2>/dev/null); then
  printf 'build-native-ios: run this script, do not source it\n' >&2
  return 1
fi
set -euo pipefail

die() {
  printf 'build-native-ios: %s\n' "$1" >&2
  exit "${2:-1}"
}

manifest=yes
check=no
if [ "$#" -eq 1 ] && [ "$1" = '--no-manifest' ]; then
  manifest=no
elif [ "$#" -eq 1 ] && [ "$1" = '--check' ]; then
  check=yes
elif [ "$#" -ne 0 ]; then
  die 'usage: scripts/build-native-ios.sh [--no-manifest | --check]
  writes native-dist/ios/ (deleted first), build state in native/ios/IzzyDSSwiftCheck/.build-arm64/ and .build-x86_64/,
  and, without --no-manifest, native-dist/manifest.json; --check writes nothing' 2
fi

[ "$check" = yes ] || [ "$(uname -s)" = 'Darwin' ] || die 'building the iOS checker needs macOS with Xcode; nothing was changed'

# Everything the run needs, asked for while nothing is deleted yet.
tools='git swift lipo'
[ "$manifest" = no ] || tools="$tools node"
[ "$check" = no ] || tools='git node'
missing=no
for tool in $tools; do
  command -v "$tool" >/dev/null 2>&1 || {
    printf 'build-native-ios: %s is not on PATH; nothing was changed\n' "$tool" >&2
    missing=yes
  }
done
[ "$missing" = no ] || exit 1

# Where this script is, by parameter expansion only: a command substitution drops a trailing newline, and a failing
# dirname inside one would leave "/..".
self="${BASH_SOURCE[0]}"
[ ! -L "$self" ] || die "$self is a symbolic link; run the script from its own place in the repository"
case "$self" in
  */*) here="${self%/*}" ;;
  *) here='.' ;;
esac
unset CDPATH # with it set, cd could enter a folder of the same name somewhere else
# the folder as the caller named it: a link here would lead cd -P into another checkout
named="$(cd -L -- "$here" && pwd -L && printf x)"
named="${named%?x}"
[ ! -L "$named" ] || die "$named is a symbolic link; run the script from its own place in the repository"
root="$(cd -P -- "$here/.." && pwd -P && printf x)"
root="${root%?x}" # the newline pwd printed, and the x that kept any newline of the path's own

case "$root" in
  '' | /) die "cannot tell which repository this script is in (got '$root')" ;;
  *$'\n'*) die 'the checkout path holds a newline; move the checkout to a path without one' ;;
esac
[ -d "$root/scripts" ] && [ ! -L "$root/scripts" ] || die "$root/scripts is not a real folder"
[ "$root/scripts/build-native-ios.sh" -ef "$self" ] || die "$self is not $root/scripts/build-native-ios.sh"

# git must answer for this checkout, not for one the environment names (a hook sets these). The list is git's own:
# `git rev-parse --local-env-vars`.
git_variables="$(git rev-parse --local-env-vars)"
unset $git_variables
top="$(git -C "$root" rev-parse --show-toplevel 2>/dev/null)" && [ "$top" -ef "$root" ] || die "$root is not the top of a git checkout"
git -C "$root" ls-files --error-unmatch -- scripts/build-native-ios.sh >/dev/null 2>&1 || die "git does not track scripts/build-native-ios.sh in $root"

checker="$root/native/ios/IzzyDSSwiftCheck"
manifest_script="$root/scripts/write-native-manifest.mjs"
check_script="$root/scripts/check-native-ios.mjs"
out="$root/native-dist/ios"
real_output_path() {
  [ ! -L "$root/native-dist" ] && [ ! -L "$out" ]
}
# Every path the run deletes, builds in or runs: a link left at one would lead it somewhere else.
for used in "$root/native-dist" "$out" "$root/native" "$root/native/ios" "$checker" "$checker/.build-arm64" \
  "$checker/.build-x86_64" "$manifest_script" "$check_script"; do
  [ ! -L "$used" ] || die "$used is a symbolic link; remove it, the build follows no link there"
done
[ -f "$checker/Package.swift" ] && [ -f "$manifest_script" ] || die "$root is not the izzy-ds repository"
# What ships besides the checker, each file as two NUL-ended fields: its path in the repository and its path under
# native-dist/ios/. It is taken from git's list, so nothing untracked or ignored can ship; and only regular files, as git
# records them and as they are on disk, reached through real folders.
payload_files() {
  local kit='native/ios/IzzyDSTestKit' rules='native/ios/rules.json' tab=$'\t' entry mode file target walked rest
  git -C "$root" ls-files -s -z -- "$rules" "$kit" | while IFS= read -r -d '' entry; do
    mode="${entry%% *}"
    file="${entry#*"$tab"}"
    case "$mode" in
      100644 | 100755) ;;
      120000) die "$file is a symbolic link in git; the payload holds regular files only" ;;
      160000) die "$file is a submodule; the payload holds regular files only" ;;
      *) die "$file has the git mode $mode; the payload holds regular files only" ;;
    esac
    case "$file" in
      "$rules") target='rules.json' ;;
      "$kit"/Tests/*) continue ;;
      "$kit"/*) target="IzzyDSTestKit/${file#"$kit"/}" ;;
      # git can match without regard to case (GIT_ICASE_PATHSPECS)
      *) die "$file is neither $rules nor under $kit/" ;;
    esac
    walked='' rest="$file"
    while [ "$rest" != "${rest#*/}" ]; do
      walked="$walked${rest%%/*}"
      rest="${rest#*/}"
      [ ! -L "$root/$walked" ] || die "$walked is a symbolic link; the payload is copied through real folders only"
      walked="$walked/"
    done
    [ -f "$root/$file" ] && [ ! -L "$root/$file" ] || die "$file is not a regular file"
    printf '%s\0%s\0' "$file" "$target"
  done
}

# Without these two there is no payload, whatever else git lists: asked before a build and before a check.
for file in native/ios/rules.json native/ios/IzzyDSTestKit/Package.swift; do
  [ -n "$(git -C "$root" ls-files -- "$file")" ] || die "git lists no $file"
done

if [ "$check" = yes ]; then
  [ -f "$check_script" ] || die "$root has no scripts/check-native-ios.mjs"
  payload_files | node "$check_script" "$root"
  exit 0
fi
rm -rf -- "$out"

# From here on a run that fails, for any reason, leaves no native-dist/ios: never half a payload.
complete=no
discard_unfinished() {
  status=$?
  trap - EXIT
  if [ "$complete" != yes ]; then
    # in a condition: under errexit a failing rm would end the trap here, with its own status
    if real_output_path && ! rm -rf -- "$out"; then
      printf 'build-native-ios: could not remove %s; what it holds is unfinished\n' "$out" >&2
    fi
    [ "$status" -ne 0 ] || status=1 # bash 3.2 can report 0 here after an unset variable
  fi
  exit "$status"
}
trap discard_unfinished EXIT

# One build per architecture, each in its own scratch folder: sharing one, the second build overwrites the first.
# SwiftPM puts compile jobs in process groups of their own, so ending this script's group does not end them. The
# end-to-end test's runner ends one group only, which is why that test then sweeps what still names its checkout.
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
# lipo's status alone does not prove it: ask the file for its slices, which it lists in no promised order.
archs="$(lipo -archs "$out/izzy-ds-swift-check")" || die 'lipo cannot read the joined checker; it must hold arm64 and x86_64'
case "$archs" in
  'arm64 x86_64' | 'x86_64 arm64') ;;
  *) die "the joined checker holds '$archs'; it must hold arm64 and x86_64 and nothing else" ;;
esac

payload_files | while IFS= read -r -d '' file && IFS= read -r -d '' target; do
  target="$out/$target"
  mkdir -p -- "${target%/*}"
  cp -- "$root/$file" "$target"
done

if [ "$manifest" = yes ]; then
  node "$manifest_script"
fi
complete=yes
