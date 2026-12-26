#!/bin/sh
# Makes a fresh Debian container of the official Node image, as root, into what the tests that need root ask for (issue
# #135): nightly.yml's root-tests job runs it from the repository's root. By hand, on a machine with Docker:
#
#   docker run --rm -it --cap-add SYS_ADMIN --security-opt apparmor=unconfined -v "$PWD":/src:ro -v /src/node_modules \
#     -w /src node:24-bookworm-slim sh -c 'sh scripts/nightly-root-container.sh && npm ci && IZZY_SUDO_TEST_USER=1000:1000 \
#     LOWER_ROOT=/ov/merged/repo1 LOWER_ROOT2=/ov/merged/repo2 npx vitest run test/lifecycle/apply-sudo.test.ts'
#
# SYS_ADMIN is for its mounts and for the tests' own bind mount. Never run it on a machine that is kept: it gives an
# account sudo without a password.
set -eu
[ "$(id -u)" = 0 ] || { echo 'nightly-root-container.sh runs as root, in a container' >&2; exit 1; }

apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends ca-certificates git jq sudo > /dev/null
# jq is for nightly.yml, which writes the job's result with it.

# The accounts of apply-sudo.test.ts: the developer (the image's own `node`, uid 1000), who may use sudo, and two others.
useradd --uid 1001 --create-home other
useradd --uid 1002 --create-home dev2
echo 'node ALL=(ALL:ALL) NOPASSWD: ALL' > /etc/sudoers.d/izzy-ds-tests
chmod 0440 /etc/sudoers.d/izzy-ds-tests

# sudo resets PATH, so a way out printed with `sudo` finds the system's izzy-ds (helpers/follow.ts): the sources' CLI here.
printf '#!/bin/sh\nexec "%s" --experimental-transform-types --no-warnings "%s/test/lifecycle/helpers/cli-child.mjs" "$@"\n' \
  "$(command -v node)" "$PWD" > /usr/local/bin/izzy-ds
chmod 0755 /usr/local/bin/izzy-ds

# Two repositories in the lower layer of an overlayfs mount (apply-round8.test.ts). Its folders are on a tmpfs: the
# container's own file system may be an overlay, which can't hold an upper layer.
mkdir /ov
mount -t tmpfs tmpfs /ov
mkdir -p /ov/lower/repo1/docs /ov/lower/repo2/docs /ov/upper /ov/work /ov/merged
printf 'x\n' > /ov/lower/repo1/docs/x.md
printf 'x\n' > /ov/lower/repo2/docs/x.md
mount -t overlay overlay -o lowerdir=/ov/lower,upperdir=/ov/upper,workdir=/ov/work /ov/merged

# The tests skip themselves where one of these is missing: here that is an error.
[ "$(id -u node):$(id -g node)" = 1000:1000 ]
[ "$(setpriv --reuid 1000 --regid 1000 --clear-groups sudo -n id -u)" = 0 ]
getent passwd dev2 > /dev/null
[ "$(stat -f -c %T /ov/merged)" = overlayfs ]
[ "$(cat /ov/merged/repo2/docs/x.md)" = x ]
echo 'the container is ready for the tests that need root'
