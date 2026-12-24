# The IZZY example

A home repository for izzy.agency's design system, built with izzy-ds: tokens, specs and an Astro app (`web/`) that
renders the site's services screen and 404 page with the site's own copy. The brand assets and copy are © IZZY Agency,
outside MIT: see [BRAND-LICENSE.md](BRAND-LICENSE.md).

## Where the texts come from

The texts of the web, iOS and Android apps, and their links to izzy.agency, are the site's own at commit `b078e5c`. The site's
repository is private, so the izzy-ds repository keeps the SHA-256 of each one, with its place in the site's files, in
`test/fixtures/izzy-site-copy.json`. What the tests prove depends on whether they can read the site:

- Without a checkout of the site (CI, a fork), `test/examples/copy-proof.test.ts` reads each app's texts and links from
  its sources and checks every one it reads against the hashes in that file. CI also builds the web app and does the same
  with the pages as built, before any script runs. A form that the tests know they can't read fails.
- That the hashes are the site's is checked only on a machine with the private checkout: with `IZZY_SITE` set to it, the
  same test also reads the site at the commit and proves every hash, every value, and that the file is exactly what its
  generator writes.

So CI fails when a text or a link changes alone. A text and its hash changed together pass CI: a reviewer sees the changed
hash, and the test on a machine with the checkout fails. A new text, or a newer commit of the site (`COMMIT` in
`test/support/site-copy.ts`), needs the file written again from the site:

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
- What happens to an Android text or address after its line. The proof holds the reviewed lines: every line of the Kotlin
  code that looks a text up or carries an address to the browser is listed in `test/support/example-copy.ts`, whole, and
  one that is new, changed or gone fails until somebody has looked at it and listed it. Past that line, the test refuses the
  usual functions that change a text, and the rest is covered elsewhere. A text: the app's reference pictures show how
  each component draws one, and the first view of the services screen; a text further down that screen, such as a later
  card's title, is in no picture. An address, which no picture shows: `ComponentContractTest` asserts that a card's link
  opens the catalog's page of its service, in English and in French, and its title the same page, and
  `ServicesScreenTest` that the contact button opens the contact page of each language, by its full address. The labels
  and the empty state's title are shown in capitals by code, as the web and iOS do by style, and the pictures show the
  result.
- Not from the site at all: the footer's year (`web/src/content/site.json`; the site takes it from the clock), the iOS
  app's name under its icon, the comma with which the Android card joins its link's text and the service's title for
  TalkBack, and the titles of izzy-ds's own gallery pages. (The Android app's name is the site's: its logo's alt text.)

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

`platforms.ios.options.timeouts` in `.izzy-ds/config.json` limits the iOS check. The iOS workflow's `timeout-minutes` is
made of them: longer than all the check's own deadlines together, so that a check that is too slow ends itself, with a
report, before GitHub ends the job. A run that outlasts the job all the same (with String Catalogs added since the
workflow was written, say) is cancelled by GitHub and leaves no report (#195). `testMinutes` (40) is one and a half times a measured nightly run.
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
