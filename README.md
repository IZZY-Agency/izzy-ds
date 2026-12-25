# izzy-ds

izzy-ds is an open-source kit that makes a team's own design system something AI coding agents can look up and cannot quietly break, on web, iOS (SwiftUI) and Android (Jetpack Compose). It is not a component library. Each team brings its own brand and components; izzy-ds gives them a token source, a spec format, an install path, checks that fail the build, and an agent workflow that ties it all together.

**Status:** pre-release, not yet published.

- [Design document](docs/design/2026-10-26-izzy-ds-design.md)
- [Get started on a web project](docs/guides/web-getting-started.md): set a new web project up with `izzy-ds init`, then run `build` and `check`
- [Web setup by hand (W1)](docs/guides/web-w1-setup.md): set the web checks up by hand, for a project that can't use `init` yet
- [Credits](CREDITS.md)

## Install

izzy-ds is not published yet (the repository is private and nothing is on npm), so the lines below are how it will be installed from its first release.

The `npx` command and the izzy-ds marketplace line below name the exact version they install. Give your coding agent this prompt:

> Set up izzy-ds in this project: run `npx --prefix=/ izzy-ds@0.0.0 init` and follow its instructions.

To add only the agent skill: `npx skills add IZZY-Agency/izzy-ds --skill izzy-ds`. This route tracks the repository, not a pinned release.

As a Claude Code plugin (impeccable's marketplace first: the izzy-ds plugin depends on impeccable's):

```sh
claude plugin marketplace add pbakaus/impeccable
claude plugin marketplace add IZZY-Agency/izzy-ds@v0.0.0
claude plugin install izzy-ds@izzy-ds
```

### Requirements

Node ≥ 22.20 on macOS, Linux or Windows. npm, pnpm or Yarn, with Yarn Berry on `nodeLinker: node-modules` or `pnpm`. pnpm and Yarn need an exact `packageManager` field. Bun isn't supported in 0.1.

An Android app needs the Android Gradle plugin 9.2.0 or a later 9.x, and Compose UI 1.11.0 or later, which is Compose BOM 2026.04.01 or later.

## Licensing

izzy-ds's code is MIT. The IZZY example's brand assets and copy are © IZZY Agency and outside MIT: see [examples/izzy/BRAND-LICENSE.md](examples/izzy/BRAND-LICENSE.md).

## Credits

- [Hardik Pandya](https://hvpandya.com/llm-design-systems), *Expose your design system to LLMs*: the method this kit generalises.
- [impeccable](https://github.com/pbakaus/impeccable) by Paul Bakaus (Apache-2.0): design judgement, quality floor, detector, reviews. Through it, also ehmo's [`platform-design-skills`](https://github.com/ehmo/platform-design-skills) (MIT).
- [Google Labs DESIGN.md](https://github.com/google-labs-code/design.md) (Apache-2.0): the DESIGN.md format and CLI.
- [W3C Design Tokens Community Group](https://www.w3.org/community/design-tokens/): [Design Tokens Format Module 2025.10](https://www.designtokens.org/tr/2025.10/format/) and [Design Tokens Resolver Module 2025.10](https://www.designtokens.org/tr/2025.10/resolver/), under the W3C Community Final Specification Agreement.
- [Style Dictionary](https://styledictionary.com) contributors (Apache-2.0, [source](https://github.com/style-dictionary/style-dictionary)): token compilation.
- [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)) (CC BY 4.0): the AI-tell checklist adapted in `skills/izzy-ds/unslop.md`, which stays under CC BY 4.0.
- Prior art: [Buoy](https://github.com/ahoybuoy/buoy) (MIT), [VoltAgent/awesome-design-md](https://github.com/VoltAgent/awesome-design-md) (MIT), [Open Design](https://github.com/nexu-io/open-design) (Apache-2.0, nexu-io).

Third-party names describe compatibility only and imply no endorsement.
