# The IZZY example

A home repository for izzy.agency's design system, built with izzy-ds: tokens, specs and an Astro app (`web/`) that
renders the site's services screen and 404 page with the site's own copy. The brand assets and copy are © IZZY Agency,
outside MIT: see [BRAND-LICENSE.md](BRAND-LICENSE.md).

## Where the texts come from

The texts of the web and iOS apps, and their links to izzy.agency, are the site's own at commit `b078e5c`. The site's
repository is private, so the izzy-ds repository keeps the SHA-256 of each one, with its place in the site's files, in
`test/fixtures/izzy-site-copy.json`. What the tests prove depends on whether they can read the site:

- Without a checkout of the site (CI, a fork), `test/examples/copy-proof.test.ts` lists each app's texts and links from
  its sources and checks every one of them against that file. CI also builds the web app and checks the texts and links
  of the pages as built, before any script runs. Neither can tell whether the file itself matches the site.
- With `IZZY_SITE` set to a checkout, the same test also reads the site at the commit and proves the file: every hash,
  every value, and that the file is exactly what its generator writes.

So a text can only become another text of the site. A new text, or a newer commit of the site (`COMMIT` in
`test/support/site-copy.ts`), needs the file written again from the site, and that change shows in review:

```sh
UPDATE_SITE_COPY=1 IZZY_SITE=<checkout of the site> npx vitest run test/examples/copy-proof.update.test.ts
```

What this does not prove:

- That the live site shows the same texts today.
- That a text or link sits in the right place. Any text of the web app passes anywhere on a page in its language, and a
  navigation item or a button may open any proven link. Only a service card is held together: its number, its title and
  its page. A wrong heading shows in the committed pictures of the pages.
- What a script writes after a page has loaded; the pictures show that too.
- How the iOS card draws a service's number; its pictures cover that.
- Not from the site at all: the footer's year (`web/src/content/site.json`; the site takes it from the clock), the iOS
  app's name under its icon, and the titles of izzy-ds's own gallery pages.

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
