# The IZZY example

A home repository for izzy.agency's design system, built with izzy-ds: tokens, specs and an Astro app (`web/`) that
renders the site's services screen and 404 page with the site's own copy. The brand assets and copy are © IZZY Agency,
outside MIT: see [BRAND-LICENSE.md](BRAND-LICENSE.md).

## Install it inside this repository

The app depends on the kit through `"izzy-ds": "file:../../.."`, the repository root, so the kit is built first. From
the repository root:

```sh
npm ci
npm run build
npm ci --prefix examples/izzy/web
```

Then run izzy-ds from `examples/izzy`, for example `npx --prefix web izzy-ds check --platform web --tier pr`.

## The iOS time limits

`platforms.ios.options.timeouts` in `.izzy-ds/config.json` limits the iOS check, and the iOS workflow's
`timeout-minutes` is the sum of the two. `testMinutes` (40) is one and a half times a measured nightly run.
`buildMinutes` (10) is a floor, not a measurement: a cold build took about a minute on a Mac, and a hosted runner is
slower.

## Copy it out before izzy-ds is published

Outside this repository `file:../../..` points at nothing. Until the kit is on npm, pack the built kit into the copy
and install the tarball, which rewrites the dependency and regenerates the lockfile. From the repository root, with
`<copy>` the folder that receives the example:

```sh
npm run build
rsync -a --exclude node_modules --exclude dist --exclude .astro examples/izzy/ <copy>/izzy/
npm pack --pack-destination <copy>/izzy/web
cd <copy>/izzy/web
npm install ./izzy-ds-0.0.0.tgz
```

`package.json` and `package-lock.json` then name `file:izzy-ds-0.0.0.tgz`; keep the tarball with the project. From
`<copy>/izzy`, `npx --prefix web izzy-ds build` and `npx --prefix web izzy-ds check --platform web --tier pr --stage source`
run as they do here.

## Missing pages

A static host answers a missing URL with `web/dist/404.html`, the 404 page in the source locale (English); a localized
404 for a missing URL under `/fr/` needs the host's own rewrite rules, sending `/fr/*` misses to `/fr/404/`.
