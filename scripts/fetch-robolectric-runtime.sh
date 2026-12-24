#!/usr/bin/env bash
# Fetches the Android runtime that Robolectric runs the tests in (191 MB) into the folder where Robolectric looks first, for
# the Android jobs of ci.yml. Without it Robolectric fetches the runtime itself while the tests start, in one try, and the
# job fails when Maven Central refuses (issue #194). A runtime that is there, and is the right one, is not fetched again.
#
# Only the JAR: once it is there, Robolectric reads neither its POM nor its checksum (MavenArtifactFetcher.java, 4.17).
#
# The JAR's name follows from Robolectric's version and the SDK level (DefaultSdkProvider.java of that version), and
# test/repo/android-ci.test.ts fails when these two are not the kit's. After a change of one: the new name goes into
# VERSION, and SHA512 is what Maven Central publishes beside the JAR (<the JAR's address>.sha512).
set -euo pipefail

ROBOLECTRIC=4.17
SDK=35
VERSION=15-robolectric-13954326-i7
SHA512=5fc64ffccf4788154162686b3966ddd63abea8326542c465e2a7f0129fc92770d0e1e8ddcfabd7f1500e491ec02e3b4104b9e51b61fccd9cf08006c9dc02987c

folder="org/robolectric/android-all-instrumented/$VERSION"
name="android-all-instrumented-$VERSION.jar"
jar="$HOME/.m2/repository/$folder/$name"
what="Robolectric $ROBOLECTRIC's runtime for SDK $SDK ($name)"

is_the_runtime() { [ "$(shasum -a 512 "$1" | cut -d ' ' -f 1)" = "$SHA512" ]; }

if [ -f "$jar" ] && is_the_runtime "$jar"; then
  echo "$what is there"
  exit 0
fi

mkdir -p "$(dirname "$jar")"
part="$jar.part"
trap 'rm -f "$part"' EXIT
# 8 tries, 1 to 64 seconds apart, or as long as the server's Retry-After says; no new try after 10 minutes. Any error is
# tried again, a broken transfer too; one that stalls for a minute counts as broken. Maven Central sends some requests on to
# its files on GitHub, two hops away: redirects are followed, to https only. Whatever host answers, the sha512 decides
if ! answer="$(curl --fail --location --proto-redir '=https' --max-redirs 3 --no-progress-meter --connect-timeout 30 --speed-limit 1024 --speed-time 60 \
  --retry 7 --retry-all-errors --retry-max-time 600 --output "$part" \
  --write-out 'HTTP %{http_code}, %{size_download} bytes, type %{content_type}, %{num_redirects} redirects, from %{url_effective}' \
  "https://repo1.maven.org/maven2/$folder/$name")"; then
  echo "the answer: ${answer%%\?*}"
  echo "::error::Maven Central didn't give $what"
  exit 1
fi
answer="${answer%%\?*}" # the rest of the address is the other host's signature
if ! is_the_runtime "$part"; then
  echo "the answer: $answer, starts with: $(head -c 300 "$part" | tr -s '[:space:]' ' ' | LC_ALL=C tr -cd '[:print:]')"
  echo "::error::what Maven Central gave for $what doesn't have the sha512 in scripts/fetch-robolectric-runtime.sh; it is removed"
  exit 1
fi
mv -f "$part" "$jar"
echo "fetched $what: $answer"
