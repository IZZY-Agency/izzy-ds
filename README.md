# izzy-ds

izzy-ds is an open-source kit that makes a team's own design system something AI coding agents can look up and cannot quietly break, on web, iOS (SwiftUI) and Android (Jetpack Compose). It is not a component library. Each team brings its own brand and components; izzy-ds gives them a token source, a spec format, an install path, checks that fail the build, and an agent workflow that ties it all together.

**Status:** pre-release, not yet published.

- [Design document](docs/design/2026-10-26-izzy-ds-design.md)
- [Get started on a web project](docs/guides/web-getting-started.md): set a new web project up with `izzy-ds init`, then run `build` and `check`
- [Web setup by hand (W1)](docs/guides/web-w1-setup.md): set the web checks up by hand, for a project that can't use `init` yet
- [Credits](CREDITS.md)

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
