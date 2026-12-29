# Set up izzy-ds on a web project by hand (W1)

This guide sets up izzy-ds's web checks in a project by hand. It was written from a real run on a new Next.js app. Every command below was run, and every result quoted is what izzy-ds printed.

W1 is the first web milestone. It gives you:

- token output: CSS custom properties per brand and appearance, and an optional Tailwind v4 theme;
- the freshness, spec and token checks;
- the web source checks: stylelint with the izzy-ds rules, the template and JSX scanner, Tailwind classes compiled with your own Tailwind, the ESLint accessibility pack, and impeccable.

`izzy-ds init` now exists, and so do the rendered checks. To set up a new project with them, follow [Get started on a web project with izzy-ds init](web-getting-started.md) instead. This guide is for a project that can't use `init` yet: you write the setup files yourself, and you run the check with an explicit list of stages.

The run behind this guide used macOS, Node 22.23.4, npm 10.9.9, git 2.56.0, Next.js 16.4.3 (from `create-next-app`), Tailwind CSS 4.3.3, ESLint 9.39.5 and Storybook 10.6.5.

## Contents

- [Prerequisites](#prerequisites)
- [1. Install izzy-ds](#1-install-izzy-ds)
- [2. Install the tools izzy-ds drives](#2-install-the-tools-izzy-ds-drives)
- [3. Write the config](#3-write-the-config)
- [4. Add the tokens](#4-add-the-tokens)
- [5. Build](#5-build)
- [6. Wire the token CSS into the app](#6-wire-the-token-css-into-the-app)
- [7. Use the tokens](#7-use-the-tokens)
- [8. Check](#8-check)
- [9. CI](#9-ci)
- [10. Editor feedback (optional)](#10-editor-feedback-optional)
- [Rules for a W1 setup](#rules-for-a-w1-setup)
- [Known limits](#known-limits)
- [Committed `node_modules`](#committed-node_modules)
- [What W2 adds](#what-w2-adds)

## Prerequisites

- **Node 22.20 or later.** izzy-ds's `package.json` sets `"engines": { "node": ">=22.20" }`.
- **git 2.36.0 or later.** The project must be a git work tree. `izzy-ds check --base` and `--changed` read git. Each run also uses git to make sure no tool it loads is committed under `node_modules` (see [Committed `node_modules`](#committed-node_modules)). With an older git, that listing stops with an error that names the version izzy-ds needs. Outside a git work tree the plain check still runs, but that safety check is skipped.
- **A web project with its own `package.json`**, at the root of the repository or in a subfolder. This guide's example is at the root. See [Rules for a W1 setup](#rules-for-a-w1-setup) for a project in a subfolder.

The example project in this guide is a new Next.js app:

```sh
npx create-next-app@16.4.3 my-app --ts --app --tailwind --eslint --src-dir --use-npm --import-alias '@/*' --no-agent-feedback --yes
cd my-app
```

Storybook is optional. This is the non-interactive form that worked (it installed Storybook 10.6.5 in 18 seconds):

```sh
CI=1 npm create storybook@latest -- --yes --no-dev --disable-telemetry --package-manager npm --features docs a11y
```

Storybook's init adds sample stories under `src/stories/`, including `Configure.mdx`. izzy-ds can't check `.mdx` files, so a check that sees one ends with an error (exit 2): `unsupported markup (.mdx); izzy-ds can't check it; exclude it from platforms.web.source`. Commit what Storybook added, then delete the samples before your first check:

```sh
git add -A && git commit -qm "Add Storybook"
git rm -rq src/stories
```

## 1. Install izzy-ds

izzy-ds isn't published to npm yet. Build a tarball from a checkout of the izzy-ds repository, put it in your project's `vendor/` folder, and commit it, so that `npm ci` works in CI.

In your project, create the folder (`npm pack` doesn't create it):

```sh
mkdir -p vendor
```

In the izzy-ds checkout:

```sh
npm ci
npm run build
npm pack --pack-destination <path-to-my-app>/vendor
```

Back in your project:

```sh
npm install --save-dev ./vendor/izzy-ds-0.0.0.tgz
npx --no-install izzy-ds --version
```

The last command prints `0.0.0`.

Use `npx --no-install izzy-ds` (or `./node_modules/.bin/izzy-ds`), never a bare `npx izzy-ds`. Without a local install, a bare `npx` would fetch a package called `izzy-ds` from the npm registry, and that name isn't izzy-ds's yet.

## 2. Install the tools izzy-ds drives

izzy-ds runs your project's own copies of stylelint, ESLint plugins and impeccable. They must be installed in the project, at the exact versions in izzy-ds's `compat.json`. A missing tool, or one at another version, stops the web checks with an error (exit 2).

For the example app (CSS, SCSS, React with ESLint 9):

```sh
npm install --save-dev --save-exact stylelint@17.16.0 stylelint-declaration-strict-value@1.12.1 impeccable@4.7.0 postcss-scss@4.0.9 eslint-plugin-jsx-a11y@6.10.2 sass@1.106.1
```

Which tools a project needs:

| Tool | Version | Needed when |
|---|---|---|
| `stylelint` | 17.16.0 | always |
| `stylelint-declaration-strict-value` | 1.12.1 | always |
| `impeccable` | 4.7.0 | always |
| `postcss-scss` | 4.0.9 | the project has `.scss` files |
| `postcss-less` | 6.0.0 | the project has `.less` files |
| `postcss-html` | 2.0.0 | the project has `.astro`, `.vue`, `.svelte` or `.html` files |
| `eslint-plugin-jsx-a11y` | 6.10.2 | JSX (React, Preact, Solid) with ESLint 9 |
| `eslint-plugin-jsx-a11y-x` | 0.2.0 | JSX with ESLint 10 |
| `eslint-plugin-lingui` | 0.16.0 | Lingui, with ESLint installed |
| `eslint-plugin-i18next` | 6.1.5 | i18next, with ESLint 9 |
| `sass` (or `sass-embedded`) | any `>=1.71.0 <2` | `.scss` files: izzy-ds also checks the compiled CSS |
| `less` | any `>=4.0.0 <5` | `.less` files, for the same reason |
| `tailwindcss` | any `>=4.3.3 <5.0.0` | a stylesheet imports `tailwindcss`: izzy-ds compiles your classes with it |

`create-next-app` installs `tailwindcss` as `^4`, which is in that range.

`.tsx` files also need a TypeScript parser for ESLint: `typescript-eslint` or `@typescript-eslint/parser`. A Next.js app already has `typescript-eslint` through `eslint-config-next`.

If you leave a tool out, the check tells you which one, and the command that installs it:

```text
ERROR    web:compat:stylelint  stylelint is not installed; compat.json requires 17.16.0; install it in .: npm install --save-dev --save-exact stylelint@17.16.0
```

The command uses the package manager whose lockfile is nearest to `packageDir` (npm when there is none).

## 3. Write the config

Create `.izzy-ds/config.json`:

```json
{
  "version": 1,
  "role": "both",
  "prefix": "fx",
  "sourceLocale": "en",
  "locales": ["en"],
  "a11yLevel": "AA",
  "core": { "level": "strict", "gaps": [] },
  "platforms": {
    "web": {
      "level": "strict",
      "gaps": [],
      "source": ["src/**/*"],
      "generated": ["tokens-dist/**"],
      "components": [],
      "galleries": [],
      "translations": [],
      "options": {}
    }
  },
  "outputs": ["web"],
  "outputOptions": { "web": { "tailwind": true } },
  "packageDir": ".",
  "globalStyles": [],
  "levelChanges": []
}
```

What the fields mean:

- `role: "both"`: this repository holds the tokens and the app that uses them.
- `prefix`: the start of every generated custom property name. With `fx`, the token `color.text.default` becomes `--fx-color-text-default`. `fx` is the prefix of the kit's test fixture; use your own.
- `core.level` and `platforms.web.level`: `strict` fails on every finding and on every check that didn't run. See [Exit codes](#exit-codes).
- `gaps`: checks that may stay not-run, each with a reason. They are allowed at the `observe` and `baseline` levels. At `strict` the config is refused: `gaps are allowed at levels observe and baseline, not at strict (design §7.1)`.
- `source`: globs of the UI files to check. Globs are relative to the repository root.
- `generated`: globs of generated files. They are never checked as source.
- `components`, `galleries`, `translations`: this guide leaves them empty.
- `options`: the web options. This guide keeps it `{}`. Two options matter for Tailwind (see [Tailwind classes](#tailwind-classes)): `classHelpers` and `tailwindEntry`. Leave `rendered` unset in W1: see [Rules for a W1 setup](#rules-for-a-w1-setup).
- `outputOptions.web.tailwind`: `true` also writes a Tailwind v4 theme. Leave it out if you don't use Tailwind.
- `packageDir`: the folder that holds the web project's `package.json` and `node_modules`. `"."` when the app is at the repository root, as here. For an app in a subfolder, see [Rules for a W1 setup](#rules-for-a-w1-setup).

Add izzy-ds's local state folder to `.gitignore`:

```sh
printf '\n# izzy-ds local state\n.izzy-ds/cache/\n' >> .gitignore
```

## 4. Add the tokens

Tokens live in `tokens/`, as W3C DTCG JSON, with a resolver file that says how brands and appearances combine. This guide doesn't invent a brand. It copies the token set from the kit's own test fixture, `test/fixtures/tokens/basic/tokens/`, which is also the set izzy-ds's W1 acceptance test uses. From the project root:

```sh
cp -R <path-to-izzy-ds>/test/fixtures/tokens/basic/tokens ./tokens
```

Then add `tokens/README.md`, so nobody takes these values for a brand:

```md
# Example token values: not a brand

Every file in this folder is a copy of the izzy-ds kit's test fixture
`test/fixtures/tokens/basic/tokens/`. These are the kit's test-fixture values,
not a brand. Replace them with your brand's values.
```

### Example values from the kit's test fixtures: replace with your brand's

The set has two brands (`fixture-a`, the default, and `fixture-b`), a light and a dark appearance, and one override for `fixture-b` in dark. Each token file carries `"$description": "Test input for izzy-ds tests. Not a real brand."`.

`tokens/izzy-ds.resolver.json`:

```json
{
  "version": "2025.10",
  "name": "Fixture System",
  "description": "Test input for izzy-ds tests. Not a real brand.",
  "sets": {
    "foundation": {
      "sources": [
        { "$ref": "foundation/scale.tokens.json" },
        { "$ref": "foundation/components.tokens.json" }
      ]
    }
  },
  "modifiers": {
    "brand": {
      "contexts": {
        "fixture-a": [{ "$ref": "brands/fixture-a.tokens.json" }],
        "fixture-b": [{ "$ref": "brands/fixture-b.tokens.json" }]
      },
      "default": "fixture-a"
    },
    "appearance": {
      "contexts": {
        "light": [{ "$ref": "appearance/light.tokens.json" }],
        "dark": [{ "$ref": "appearance/dark.tokens.json" }]
      },
      "default": "light"
    },
    "brand-appearance": {
      "contexts": {
        "none": [],
        "fixture-b.dark": [{ "$ref": "overrides/fixture-b.dark.tokens.json" }]
      },
      "default": "none"
    }
  },
  "resolutionOrder": [
    { "$ref": "#/sets/foundation" },
    { "$ref": "#/modifiers/brand" },
    { "$ref": "#/modifiers/appearance" },
    { "$ref": "#/modifiers/brand-appearance" }
  ]
}
```

`tokens/foundation/scale.tokens.json`:

```json
{
  "$description": "Test input for izzy-ds tests. Not a real brand.",
  "space": {
    "$type": "dimension",
    "$extensions": { "agency.izzy.ds": { "tier": "primitive" } },
    "2": { "$value": { "value": 8, "unit": "px" } },
    "3": { "$value": { "value": 12, "unit": "px" } },
    "inline": {
      "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
      "md": { "$value": "{space.3}" }
    }
  },
  "radius": {
    "$type": "dimension",
    "$extensions": { "agency.izzy.ds": { "tier": "primitive" } },
    "1": { "$value": { "value": 4, "unit": "px" } },
    "control": {
      "$value": "{radius.1}",
      "$extensions": { "agency.izzy.ds": { "tier": "semantic" } }
    }
  },
  "font": {
    "$extensions": { "agency.izzy.ds": { "tier": "primitive" } },
    "size": {
      "$type": "dimension",
      "3": { "$value": { "value": 16, "unit": "px" } }
    },
    "weight": {
      "$type": "fontWeight",
      "regular": { "$value": 400 }
    },
    "line-height": {
      "$type": "number",
      "body": { "$value": 1.5 }
    }
  },
  "motion": {
    "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
    "duration": {
      "$type": "duration",
      "fast": { "$value": { "value": 150, "unit": "ms" } }
    }
  },
  "breakpoint": {
    "$type": "dimension",
    "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
    "md": { "$value": { "value": 768, "unit": "px" } }
  },
  "shadow": {
    "$type": "shadow",
    "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
    "raised": {
      "$value": {
        "color": "{palette.neutral.950}",
        "offsetX": { "value": 0, "unit": "px" },
        "offsetY": { "value": 2, "unit": "px" },
        "blur": { "value": 4, "unit": "px" },
        "spread": { "value": 0, "unit": "px" }
      }
    }
  }
}
```

`tokens/foundation/components.tokens.json`:

```json
{
  "$description": "Test input for izzy-ds tests. Not a real brand.",
  "typography": {
    "$type": "typography",
    "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
    "body": {
      "$value": {
        "fontFamily": "{font.family.body}",
        "fontSize": "{font.size.3}",
        "fontWeight": "{font.weight.regular}",
        "letterSpacing": { "value": 0, "unit": "px" },
        "lineHeight": "{font.line-height.body}"
      }
    }
  },
  "button": {
    "$extensions": { "agency.izzy.ds": { "tier": "component" } },
    "primary": {
      "background": { "$type": "color", "$value": "{color.action.primary}" },
      "focus-ring": { "$type": "color", "$value": "{color.action.primary}" },
      "radius": { "$type": "dimension", "$value": "{radius.control}" }
    }
  }
}
```

`tokens/brands/fixture-a.tokens.json`:

```json
{
  "$description": "Test input for izzy-ds tests. Not a real brand.",
  "palette": {
    "$type": "color",
    "$extensions": { "agency.izzy.ds": { "tier": "primitive" } },
    "neutral": {
      "50": { "$value": { "colorSpace": "srgb", "components": [1, 1, 1], "hex": "#ffffff" } },
      "950": { "$value": { "colorSpace": "srgb", "components": [0.2, 0.2, 0.2], "hex": "#333333" } }
    },
    "accent": {
      "500": { "$value": { "colorSpace": "srgb", "components": [0, 0.4, 0.8], "hex": "#0066cc" } }
    }
  },
  "font": {
    "$extensions": { "agency.izzy.ds": { "tier": "primitive" } },
    "family": {
      "$type": "fontFamily",
      "body": { "$value": ["system-ui", "sans-serif"] }
    }
  }
}
```

`tokens/brands/fixture-b.tokens.json`:

```json
{
  "$description": "Test input for izzy-ds tests. Not a real brand.",
  "palette": {
    "$type": "color",
    "$extensions": { "agency.izzy.ds": { "tier": "primitive" } },
    "neutral": {
      "50": { "$value": { "colorSpace": "srgb", "components": [1, 1, 0.8], "hex": "#ffffcc" } },
      "950": { "$value": { "colorSpace": "srgb", "components": [0, 0, 0.2], "hex": "#000033" } }
    },
    "accent": {
      "500": { "$value": { "colorSpace": "srgb", "components": [0.6, 0, 0], "hex": "#990000" } }
    }
  },
  "font": {
    "$extensions": { "agency.izzy.ds": { "tier": "primitive" } },
    "family": {
      "$type": "fontFamily",
      "body": { "$value": ["serif"] }
    }
  }
}
```

`tokens/appearance/light.tokens.json`:

```json
{
  "$description": "Test input for izzy-ds tests. Not a real brand.",
  "color": {
    "$type": "color",
    "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
    "text": {
      "default": { "$value": "{palette.neutral.950}" },
      "on-action": { "$value": "{palette.neutral.50}" }
    },
    "surface": {
      "default": { "$value": "{palette.neutral.50}" }
    },
    "action": {
      "primary": { "$value": "{palette.accent.500}" }
    }
  }
}
```

`tokens/appearance/dark.tokens.json`:

```json
{
  "$description": "Test input for izzy-ds tests. Not a real brand.",
  "color": {
    "$type": "color",
    "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
    "text": {
      "default": { "$value": "{palette.neutral.50}" },
      "on-action": { "$value": "{palette.neutral.50}" }
    },
    "surface": {
      "default": { "$value": "{palette.neutral.950}" }
    },
    "action": {
      "primary": { "$value": "{palette.accent.500}" }
    }
  }
}
```

`tokens/overrides/fixture-b.dark.tokens.json`:

```json
{
  "$description": "Test input for izzy-ds tests. Not a real brand.",
  "color": {
    "$type": "color",
    "$extensions": { "agency.izzy.ds": { "tier": "semantic" } },
    "action": {
      "primary": { "$value": { "colorSpace": "srgb", "components": [0.4, 0, 0], "hex": "#660000" } }
    }
  }
}
```

`tokens/contrast.json` lists the text and surface pairs that must meet WCAG AA in every brand and appearance. A `strict` check needs it: without it, `core:contrast` doesn't run (`tokens/contrast.json is missing; strict needs the pairs it declares (see the setup guide)`), and the check exits 1.

```json
{
  "version": 1,
  "pairs": [
    { "foreground": "color.text.default", "background": "color.surface.default", "use": "body" },
    { "foreground": "color.text.on-action", "background": "color.action.primary", "use": "body" }
  ]
}
```

`tokens/tests/core.json` pins resolved values, so a change to a palette that moves them fails the check. It is optional.

```json
{
  "version": 1,
  "cases": [
    {
      "brand": "fixture-a",
      "appearance": "light",
      "tokens": {
        "color.text.default": "#333333",
        "color.surface.default": "#ffffff",
        "color.action.primary": "#0066cc",
        "color.text.on-action": "#ffffff"
      }
    },
    {
      "brand": "fixture-a",
      "appearance": "dark",
      "tokens": {
        "color.text.default": "#ffffff",
        "color.surface.default": "#333333",
        "color.action.primary": "#0066cc",
        "color.text.on-action": "#ffffff"
      }
    },
    {
      "brand": "fixture-b",
      "appearance": "light",
      "tokens": {
        "color.text.default": "#000033",
        "color.surface.default": "#ffffcc",
        "color.action.primary": "#990000",
        "color.text.on-action": "#ffffcc"
      }
    },
    {
      "brand": "fixture-b",
      "appearance": "dark",
      "tokens": {
        "color.text.default": "#ffffcc",
        "color.surface.default": "#000033",
        "color.action.primary": "#660000",
        "color.text.on-action": "#ffffcc"
      }
    }
  ]
}
```

`tokens/aliases.json` gives an existing variable name to a token. It is optional. Here `--legacy-gap` becomes an alias of `space.inline.md`, written to `tokens-dist/css/aliases.css`.

```json
{ "version": 1, "web": { "--legacy-gap": "space.inline.md" } }
```

This set doesn't define every required name in izzy-ds's standard vocabulary (spec §5.2). For the web it lacks `color.surface.page`, `color.border.control`, `color.focus.ring`, `color.status.error` and `size.target.web`. The W1 check doesn't enforce that list, so the example still passes. Your brand's set should define them.

## 5. Build

```sh
npx --no-install izzy-ds build
```

It prints `izzy-ds build: wrote 9 files` and writes:

- `tokens-dist/css/tokens.css`: one block per brand and appearance;
- `tokens-dist/css/tailwind.css`: the Tailwind theme (only with `outputOptions.web.tailwind`);
- `tokens-dist/css/themes.json` and `tokens-dist/css/aliases.css`;
- `tokens-dist/registry.json`: every token the UI may use;
- `tokens-dist/artifact.json`: the digest of every output, which a consumer pins (`role: "both"` and `"home"` write it);
- `DESIGN.md` and `.impeccable/design.json`: what impeccable reads;
- `specs/index.md`.

Commit them all, with `tokens/` and `.izzy-ds/config.json`. The check compares these files, as they are on disk, with what the build would write now.

Run the build again after every token change. Never edit the generated files by hand.

### Where izzy-ds looks for the project

Every command works on the project root: the nearest folder, at or above the one you run it from, that holds `.izzy-ds/config.json`. The search never goes above the top of the git work tree (outside git, it goes up to the filesystem root). So `npx --no-install izzy-ds check --stage spec freshness source` run in `src/components/` checks the whole project, as it does from the root. When no folder on the way up has the config, the command stops (exit 2) with `.izzy-ds/config.json not found`, then the folders it searched and a link to this guide.

To name the root yourself, pass `--root <dir>`, before or after the command. It is resolved from the current folder, and nothing is searched. From the folder that holds `my-app/`:

```sh
my-app/node_modules/.bin/izzy-ds --root my-app check --stage spec freshness source
```

## 6. Wire the token CSS into the app

`src/app/globals.css` imports Tailwind, the token blocks and the token theme, in this order:

```css
@import "tailwindcss";
@import "../../tokens-dist/css/tokens.css";
@import "../../tokens-dist/css/tailwind.css";

body {
  background: var(--fx-color-surface-default);
  color: var(--fx-color-text-default);
  font: var(--fx-typography-body);
}
```

`tokens-dist/css/tailwind.css` clears every Tailwind theme scale whose utilities set a constrained property: colours, fonts, text sizes, spacing, font weights, letter spacing, line heights, radii, shadows, easings, animations and the default transition. Only token names are left there. A class from a cleared scale (`p-4`, `bg-zinc-50`, `text-3xl`, `font-semibold`) compiles to nothing, and the check reports it with the token classes to use instead (see [Tailwind classes](#tailwind-classes)). The breakpoint and container scales are kept, so `md:` and `@md:` variants still work; the classes they drive, such as `max-w-3xl` and `container`, are judged instead (see [Tailwind classes](#tailwind-classes)).

`src/app/layout.tsx` imports `globals.css`. The brand and appearance attributes, when you set them, go on `<html>`:

```tsx
import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Create Next App",
  description: "Generated by create next app",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
```

With no attribute, the default brand applies, and the appearance follows the system setting (`prefers-color-scheme`). `<html data-theme="dark">` forces the dark appearance, and `<html data-brand="fixture-b">` picks the other brand.

This guide removes the starter's Geist fonts, so that typography comes only from the tokens.

**Next.js 16.4.3 and CSS modules.** `create-next-app` 16.4.3 runs `@tailwindcss/turbopack` on every `*.css` file with `as: "*.css"`. That turns CSS modules into global CSS: the class names come out `undefined`. This isn't an izzy-ds issue, but this guide uses a CSS module, so its `next.config.ts` keeps modules out of that rule:

```ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        condition: { not: { path: /\.module\.css$/ } },
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
```

**Storybook.** To see the tokens in stories, import the token CSS in `.storybook/preview.tsx`:

```tsx
import type { Preview } from '@storybook/nextjs-vite'
import '../tokens-dist/css/tokens.css'

const preview: Preview = {
  parameters: {
    controls: {
      matchers: {
       color: /(background|color)$/i,
       date: /Date$/i,
      },
    },
  },
};

export default preview;
```

## 7. Use the tokens

In a constrained property (colour, spacing, size, radius, border width, typography, shadow, motion), use a registry token, through `var(--fx-…)` or a Tailwind class from the token theme. A few literals stay allowed, such as `0`, `auto` for margins, `none`, `inherit`, `currentcolor`, and `%` for sizes and radii.

The tokens of the example set, as Tailwind classes:

| Token | Custom property | Tailwind |
|---|---|---|
| `color.text.default` | `--fx-color-text-default` | `text-text-default` |
| `color.surface.default` | `--fx-color-surface-default` | `bg-surface-default` |
| `color.action.primary` | `--fx-color-action-primary` | `bg-action-primary` |
| `space.inline.md` | `--fx-space-inline-md` | `p-inline-md`, `gap-inline-md` |
| `radius.control` | `--fx-radius-control` | `rounded-control` |
| `shadow.raised` | `--fx-shadow-raised` | `shadow-raised` |
| `typography.body` | `--fx-typography-body` | none: use `font: var(--fx-typography-body)` |

`src/components/Card.tsx` uses a Tailwind class, a CSS module and an inline style:

```tsx
import type { ReactNode } from "react";
import styles from "./Card.module.css";

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={`${styles.card} bg-surface-default text-text-default p-inline-md`}>
      <h2 className={styles.title}>{title}</h2>
      <div style={{ marginBlockStart: "var(--fx-space-inline-md)" }}>{children}</div>
    </section>
  );
}
```

`src/components/Card.module.css`:

```css
.card {
  border-radius: var(--fx-radius-control);
  box-shadow: var(--fx-shadow-raised);
}

.title {
  color: var(--fx-color-action-primary);
}
```

`src/components/Notice.module.scss`. A Sass variable may hold a token; izzy-ds checks every definition of it:

```scss
$notice-gap: var(--fx-space-inline-md);

.notice {
  padding-block: $notice-gap;
  padding-inline: $notice-gap;
  background: var(--fx-color-action-primary);
  color: var(--fx-color-text-on-action);

  strong {
    font: var(--fx-typography-body);
  }
}
```

`src/components/Notice.tsx`:

```tsx
import type { ReactNode } from "react";
import styles from "./Notice.module.scss";

export function Notice({ children }: { children: ReactNode }) {
  return (
    <p className={styles.notice}>
      <strong>{children}</strong>
    </p>
  );
}
```

`src/components/Card.stories.tsx`:

```tsx
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { Card } from "./Card";

const meta = {
  title: "Card",
  component: Card,
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { title: "Card", children: "Card body" },
};
```

`src/app/page.tsx`:

```tsx
import { Card } from "@/components/Card";
import { Notice } from "@/components/Notice";

export default function Home() {
  return (
    <main className="p-inline-md">
      <Card title="To get started, edit page.tsx">
        <Notice>This page uses only design tokens.</Notice>
      </Card>
    </main>
  );
}
```

The starter's own `page.tsx` and `globals.css` are full of raw values. On the first check of the untouched starter (after `izzy-ds build`, with Storybook's samples still in place), izzy-ds reported 286 findings and one error, the `.mdx` file, and exited 2. Replace them as above.

`next build` then succeeds. Its CSS holds the `--fx-…` custom properties for every brand and appearance block, and the module classes use them:

```sh
npx next build
grep -o -- '--fx-color-text-default' .next/static/chunks/*.css | sort | uniq -c
```

`npx storybook build --disable-telemetry` also succeeds, and `storybook-static/assets/iframe-*.css` holds the token blocks.

## 8. Check

### The W1 command

```sh
npx --no-install izzy-ds check --stage spec freshness source
```

On the example app it prints:

```text
izzy-ds check · tier pr · stages freshness, spec, source
coverage web  23 source units · 0 components, 0 states, 0 configurations (0 cached) · 0 other units
0 new · 0 baselined · 0 observed · 0 suppressed · 0 errors · 0 not-run (0 blocking) · 0 ci-only → exit 0
```

In a hand setup without a gallery, pass `--stage spec freshness source`. Without `--stage`, the check also runs the `rendered` stage. A project with no `platforms.web.options.rendered` gets one `NOT-RUN web:rendered:setup` unit that names the option to set; a project whose Playwright has no Chromium gets `NOT-RUN web:rendered:browser`, with the install command of the project's own Playwright; a project with no spec for web, or a gallery with no states, gets `web:rendered:specs` or `web:rendered:gallery`. A `strict` check exits 1 for any of them. A project whose build fails, or whose server never answers, gets `ERROR web:rendered:build` or `ERROR web:rendered:server` with the exit code or the time it waited, and the check exits 2 at every enforcement level.

What each stage checks:

| Stage | Checks |
|---|---|
| `freshness` | the committed generated files match what `izzy-ds build` would write now |
| `spec` | the token source, the token tests, contrast in every brand and appearance, and the specs |
| `source` | each source file with stylelint and the izzy-ds rules, the template and JSX scanner, ESLint's accessibility pack, and impeccable |
| `rendered` | each gallery state and route in Playwright's Chromium: axe, the pseudo-locale pass, looping animations, reflow at 320 px (and axe there), text spacing, screenshots (compared on linux only) and impeccable at the DESIGN.md look |

Add `--json` for the full report, with every unit and finding.

### While you edit

The `edit` tier checks only the files you name, with the source stage only. It took about a second on one file:

```sh
npx --no-install izzy-ds check --tier edit --files src/components/Card.tsx
```

A translation catalog listed in `platforms.web.options.i18n.catalogs` is checked too, wherever it is. A catalog needs no npm tool unless `source` also takes it as a file of its own, such as a catalog that ends in `.js`. When an edit of the source catalog changes what the pseudo-locale should hold, the pseudo-locale is reported as stale until you run `izzy-ds build`.

A deleted file fails nothing by itself: an `ADVICE` line names it, on any host. These deletions can still fail:

- the source catalog or the pseudo-locale file, as the config lists them;
- a file that a Sass, Less or Tailwind stylesheet still imports: the error is on the stylesheet that lost it. In a project with such a stylesheet, a deleted file that one could import needs the npm tools, and a tool that is missing is an error that names the file and says why. At edit a template, a script or a catalog that a stylesheet imports by its full name is not looked for; the `pr` tier compiles every stylesheet and finds it.

### Tailwind classes

`izzy-ds check` compiles each class it finds with your own Tailwind, from your Tailwind entry (the stylesheet that imports `tailwindcss`, here `src/app/globals.css`), and judges the CSS that comes out with the same rules as a stylesheet. A raw value fails with `web/tailwind-utility-value`, on the class's file and line, with the column in the message:

```text
Tailwind class "<class>" (column <c>) compiles to "<property>: <value>": <what is wrong>
```

- **Where classes are found:** `className` and `class` attributes, class directives, `@apply`, and the class helpers `clsx`, `cn`, `classnames`/`classNames`, `cva`, `tv`, `twMerge`, `twJoin`, `cx` and `tw`. Add your own helpers by name in `platforms.web.options.classHelpers` (for example `["sx"]`); they are read like `clsx`.
- **Tailwind's default scale is reported.** A class such as `p-4` or `font-semibold` builds nothing once the kit's theme is imported, so the check fails it with `web/tailwind-off-scale` and lists up to five token classes for the same property, nearest value first (for colours, the tokens of the utility's role first: surfaces for `bg-`, text colours for `text-`): `"<class>" is Tailwind's default scale, not a design token; use <token classes> (at column <c>)`. When no token serves that property, it says which token to add.
- **Classes that carry their own value fail:** `rounded-full`, `border`, `p-px`, `duration-150`, `max-w-3xl` and `container`, for example. Use token classes (`rounded-control`, `p-inline-md`) instead.
- **Transitions need motion tokens.** `transition` falls back to Tailwind's default easing and duration, which are raw. Declare `motion.easing.standard` in your tokens (izzy-ds maps it to Tailwind's default easing), or give the element `ease-<token>` and `duration-(--fx-motion-duration-<name>)` beside `transition-[<property>]`. The example token set has no easing token, so `transition` fails there.
- **Opacity modifiers need alpha tokens.** `bg-action-primary/50` mixes the colour in the browser (`color-mix()`), which is a raw colour. Declare the translucent colour as its own token and use that class. This is the current ruling and may change.
- **More than one stylesheet imports `tailwindcss`?** Name the one your app loads in `platforms.web.options.tailwindEntry`. Until then, the Tailwind check doesn't run (`NOT-RUN web:source:tailwind`), and says so.
- **Not checked:** a class string kept in a plain constant and passed to `className` later, or built at run time.

Classes added after `p-inline-md` in the example's `Card.tsx` (one at a time), and a `cn()` call in another file, gave:

```text
FAIL     web/tailwind-off-scale  src/components/Card.tsx:6  "p-4" is Tailwind's default scale, not a design token; use p-inline-md (at column 90)
FAIL     web/tailwind-off-scale  src/components/Card.tsx:6  "bg-zinc-50" is Tailwind's default scale, not a design token; use bg-surface-default (at column 90)
FAIL     web/tailwind-off-scale  src/components/Card.tsx:6  "text-zinc-900" is Tailwind's default scale, not a design token; use text-text-default, text-text-on-action (at column 90)
FAIL     web/tailwind-off-scale  src/components/Card.tsx:6  "font-semibold" is Tailwind's default scale, not a design token; no token utility of the registry fits font-*: add a font-weight token, or use an arbitrary value with a registry variable (at column 90)
FAIL     web/tailwind-utility-value  src/components/Card.tsx:6  Tailwind class "rounded-full" (column 90) compiles to "border-radius: calc(infinity * 1px)": Raw value "1px" (part of "calc(infinity * 1px)") in "border-radius"; use a design token: var(--fx-<token>) from the registry.
FAIL     web/tailwind-utility-value  src/components/Card.tsx:6  Tailwind class "max-w-3xl" (column 90) compiles to "max-width: var(--container-3xl)": "var(--container-3xl)" in "max-width" is not a registry token or an alias of one.
FAIL     web/tailwind-utility-value  src/components/Card.tsx:6  Tailwind class "transition" (column 90) compiles to "transition-timing-function: var(--tw-ease, ease)": Raw fallback "ease" in "transition-timing-function"; a var() fallback must be a token too; Tailwind's transition utilities fall back to a default easing and duration: declare motion.easing.standard in your tokens (izzy-ds maps it to Tailwind's default easing), or give the same element ease-<token> and duration-(--fx-motion-duration-<name>) beside transition-[<property>]
FAIL     web/tailwind-utility-value  src/components/Card.tsx:6  Tailwind class "bg-action-primary/50" (column 90) compiles to "background-color: color-mix(in oklab, var(--fx-color-action-primary) 50%, transparent)": Raw value "color-mix(in oklab, var(--fx-color-action-primary) 50%, transparent)" in "background-color"; use a design token: var(--fx-<token>) from the registry; the /50 opacity modifier mixes the colour in the browser: declare the translucent colour as its own token (an alpha token) and use that utility
FAIL     web/tailwind-utility-value  src/components/Pill.tsx:2  Tailwind class "rounded-full" (column 63) compiles to "border-radius: calc(infinity * 1px)": Raw value "1px" (part of "calc(infinity * 1px)") in "border-radius"; use a design token: var(--fx-<token>) from the registry.
```

Each one exits 1. `container` gives one finding per breakpoint (`max-width: 40rem` … `96rem`).

### Motion and copy rules

Five rules fail the motion and copy habits that make a screen read as machine-made. The unslop review (`skills/izzy-ds/unslop.md`) covers the rest by judgement.

- `web/transition-all`: a transition of `all`, written (`transition: all 200ms`), implied by a shorthand that names no property (`transition: 200ms ease`), or compiled from a class (`transition-all`).
- `web/animated-layout-property`: a transition or `@keyframes` block that animates a size, an inset, a margin, a padding or the font size, `font` included (`transition-[width]`, `transition: font-size 200ms`).
- `web/hover-scale`: a scale-up on hover (`hover:scale-105`, `group-hover:scale-105`, `transform: scale(1.05)` under `:hover`).
- `web/copy-emoji`: an emoji in a string of a JSON catalog named in `platforms.web.options.i18n.catalogs`.
- `web/copy-exclamation`: an exclamation mark in such a string.

The motion rules read stylesheets (CSS, SCSS, Less), inline styles and Tailwind classes; the copy rules read the JSON catalogs. Each finding is a `fail`, and no setting turns a rule off: a brand that wants one of these keeps it in the baseline, where the decision is reviewed.

At source, a motion rule fails only what one place proves: one stylesheet block, all of one element's literal classes, or one element's static inline style. Each is judged as written, even where another rule, or a Vue parent's fallthrough class or style on a component's root element, overrides it. The rules read valid CSS: a malformed declaration value, at-rule prelude, descriptor or block structure is one a browser drops, so a finding on it may not apply. Stylelint's validity rules report malformed CSS (`declaration-property-value-no-unknown`, `at-rule-prelude-no-invalid`, `at-rule-descriptor-value-no-unknown`, `at-rule-descriptor-no-unknown`, `at-rule-no-unknown`, `selector-no-invalid`, `no-invalid-position-declaration`, `syntax-string-no-invalid` and `media-query-no-invalid`); add them to your own stylelint config if you want them, since izzy-ds's doesn't enable them. A `var()`, a preprocessor variable or a run-time value in the duration slot counts as a non-zero duration, unless it names a property the build registers with a universal-syntax (`"*"`) `@property` and `inherits: false` that the class list doesn't set: that one is read as CSS defines it (its `initial-value`, else the `var()`'s fallback). A typed or nested registration decides nothing, so the transition is skipped. A math function without one (`calc(0s)`), an `inherit` or `revert-layer` duration and a missing duration decide nothing. Each property in a transition list is judged by its last occurrence, shorthands included, in every writing mode: a later logical property that may be the same edge skips it (`margin-left 1s, margin-inline-start 0s`), and one that leaves other sides moving doesn't (`padding 1s, padding-inline-start 0s` fails). A hover is a `:hover` in the block's own selector, or a hover variant (`hover`, `group-hover`, `peer-hover`, `[&:hover]`) beside only condition variants (default breakpoints, `dark`, `motion-safe`, `pointer-fine`, `supports-*`); any other variant, or a negated hover (`:not(:hover)`), means no motion rule judges that class or block, and redefining a built-in variant is out of scope. When the motion rules can't judge a file, its unit's detail says why (`the motion rules couldn't judge <file>: <reason>`), and the other rules' findings stay. A class list whose transitions use more than 32 variant sets is left to the rendered pass, and a script or Astro file nested more than 2,000 deep (brackets and elements; in Astro, more than 2,000 unclosed `<li>` or `<p>` count, as does a capitalised `<BR>` or `<SCRIPT>`, a component there) is an error unit: oxc-parser and Astro's compiler would abort the whole run on it. Motion that needs a second place to decide is left to W2's rendered pass, which reads the transitions and hover scale the browser computes on every page. That covers:
- a class or style under a condition (`cn('transition-all', off && 'duration-0')`) or from a spread;
- a shared style object, a component's `className` or style, a custom or package variant (`@custom-variant pointer`);
- a repo `@utility` used as a class, an `@apply` beside hand-written transition, scale, transform or `all` declarations, and a repeated `class` or `style` attribute;
- any block child that may add to the block (an `@include`, a Less mixin call, SCSS control flow, a nested `@import`, a nested or interpolated property), a block another place emits or places (an `@include` content block, SCSS control flow, a Less detached ruleset), a rule inside an at-rule a browser drops or never applies it in (`@foo`, a vendor's, `@starting-style`; `@media`, `@supports`, `@container`, `@layer`, `@scope`, `@keyframes` and Tailwind's and the preprocessors' own are read), an interpolated selector, a selector outside a strict Selectors Level 4 subset (a block's or an arbitrary variant's, such as `[data-x=a:after]`, `.a..b`, `:global(.a)`, `svg|rect` or, in plain CSS, `&-x`, whose rule a browser drops), an `@scope` whose prelude a browser drops (`@scope (.a) to junk`), a declaration holding a malformed `var()` (`var(--x foo)`), compiled SCSS and Less, and a stylesheet the check doesn't scan.

For a button whose class list ends in `transition-all duration-200 hover:scale-105`, and a sidebar with `transition-[left,right,width] duration-200`, a run gives the lines below. A bare `transition-all` animates nothing under the kit's theme, which resets Tailwind's default duration, so it gives no finding: a property Tailwind registers with `@property` and `inherits: false` (its `--tw-duration`) is read as CSS defines it, and unset, its `var()` takes the fallback, `0s`.

```text
FAIL     web/transition-all  src/components/Btn.tsx:2  Tailwind class "transition-all" (column 45) compiles to "transition-property: all": "transition-property: all" animates every property, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)  [88232d08ad66]
FAIL     web/hover-scale  src/components/Btn.tsx:2  Tailwind class "hover:scale-105" (column 73) compiles to "--tw-scale-x: 105%": scaling up on hover ("--tw-scale-x: 105%") moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)  [6fc6331c1568]
FAIL     web/animated-layout-property  src/components/Btn.tsx:3  Tailwind class "transition-[left,right,width]" (column 43) compiles to "transition-property: left,right,width": animating "left" re-runs layout on every frame; animate transform or opacity instead  [15c396fe5829]
FAIL     web/copy-emoji  src/i18n/en.json:3  "/nav/home" (en) has an emoji ("🏠"): say it in words, or use an icon from the project's icon set  [a724a1bdf711]
FAIL     web/copy-exclamation  src/i18n/en.json:4  "/nav/save" (en) has an exclamation mark ("!"): state it plainly  [05c3097419d7]
```

**Adopting on an existing project.** Fix what you can. A project that `adopt` set up has every level at `observe`: `npx --no-install izzy-ds adopt --baseline --reason "<who>: <why>"` plans recording today's findings in the baseline and moving those scopes to `baseline`, and `apply` applies the plan. A React or Vite app without Storybook has nothing to render component states with: `adopt --import` gives web a gap for `web:rendered:setup` at `observe`, and its plan's note says so; the baseline keeps that gap, so the unit doesn't block `check` at `baseline`. Once a baseline exists, accept what is left into it one finding at a time, with who decided and why. The id is the one in brackets at the end of the finding's line:

```sh
npx --no-install izzy-ds check --accept 88232d08ad66 --reason "Design team: the shadcn/ui Button, kept until it is restyled"
```

The entry goes into `.izzy-ds/baseline.json`, so it shows up in review. A finding in the baseline no longer fails; a new one does.

**shadcn/ui.** Its components ship classes these rules fail, such as `transition-all` and `transition-[left,right,width]` beside a duration class (bare, under the kit's theme, they animate nothing and give no finding). Those sit in `cva` configs and in `cn()` calls that merge the caller's `className`, so the source stage leaves them to W2's rendered pass, which reports them on each page. When a source run does report shadcn/ui motion (a component edited to plain classes), this accepts every motion finding of one run; read the list first, because it accepts your own motion findings too:

```sh
npx --no-install izzy-ds check --stage source \
  | grep -E '^FAIL +web/(transition-all|animated-layout-property|hover-scale) ' \
  | grep -oE '\[[0-9a-f]+\]$' | tr -d '[]' \
  | while read -r id; do
      npx --no-install izzy-ds check --accept "$id" --reason "Design team: a shadcn/ui component, kept until it is restyled"
    done
```

### What a finding looks like

A raw value in each kind of file, with the exit code:

```text
FAIL     web/tailwind-arbitrary-value  src/components/Card.tsx:6  Tailwind arbitrary value "p-[13px]": Raw value "13px" in "padding"; use a design token: var(--fx-<token>) from the registry.
→ exit 1

FAIL     web/registry-only  src/components/Card.module.css:4  Raw value "13px" in "padding"; use a design token: var(--fx-<token>) from the registry.
FAIL     web/stylelint/declaration-property-unit-allowed-list  src/components/Card.module.css:4  Disallowed unit "px" for property "padding"
→ exit 1

FAIL     web/registry-only  src/components/Notice.module.scss:6  Raw value "13px" in "margin-block"; use a design token: var(--fx-<token>) from the registry.
→ exit 1 (with two stylelint findings on the same line)

FAIL     web/registry-only  src/components/Card.tsx:8  Raw value "13px" in "margin-block-start"; use a design token: var(--fx-<token>) from the registry.
→ exit 1
```

Each finding line also ends with a short id in brackets, used to accept a finding into the baseline.

A Sass variable that holds a raw value is reported where it is defined and where it is used:

```text
FAIL     web/no-raw-preprocessor-variable  src/components/Notice.module.scss:1  "$notice-gap" feeds a design-token property but holds the raw value "13px"; define it from a registry custom property (var()) instead.
```

A token changed without a rebuild:

```text
FAIL     core/stale-output  tokens-dist/css/tokens.css  tokens-dist/css/tokens.css is out of date; run izzy-ds build
FAIL     core/stale-output  DESIGN.md  DESIGN.md is out of date; run izzy-ds build
→ exit 1
```

An `<img>` without `alt` in a `.tsx` file:

```text
FAIL     web/eslint/jsx-a11y/alt-text  src/components/Card.tsx:7  img elements must have an alt prop, either with meaningful text, or an empty string for decorative images.
```

### Exceptions

A disable comment doesn't hide a finding from izzy-ds. With a reason after ` -- `, the finding is reported as suppressed and doesn't fail:

```css
.card {
  /* stylelint-disable-next-line -- why this value is allowed */
  padding: 13px;
}
```

With exactly those lines as `Card.module.css`, the check exits 0 and prints:

```text
SUPPRESS web/registry-only  src/components/Card.module.css:3  why this value is allowed
SUPPRESS web/stylelint/declaration-property-unit-allowed-list  src/components/Card.module.css:3  why this value is allowed
```

Without a reason, the finding fails as `suppressed without a reason: …` (exit 1).

A rendered finding from axe's audit (`web/axe/<rule>`, where `<rule>` is a rule of the axe-core izzy-ds pins; a misspelt one is refused as `web/rendered-exception-rule`) can be wrong on one element, for example contrast measured against a gradient. Its exception goes in the component's spec, with a reason and evidence, never in a disable comment. With this in `specs/components/card.md`, and axe failing the card link at `Card/default` in light:

```yaml
rendered-exceptions:
  - platform: web
    rule: web/axe/color-contrast
    states: [default]
    configurations: ['*,light,*,*,*']
    elements: ['a.card-link']
    reason: 'IZZY (2026-12-22): axe reads the gradient behind the link; the colours measure 5.54:1'
    evidence: [https://github.com/IZZY-Agency/izzy-ds/issues/160]
```

the check reports the finding as suppressed and names the exception. When nothing else in the run blocks, it exits 0:

```text
SUPPRESS web/axe/color-contrast  web Card/default @izzy,light,ltr,default,en a.card-link  IZZY (2026-12-22): axe reads the gradient behind the link; the colours measure 5.54:1  (exception rendered-exceptions[0] in specs/components/card.md; evidence https://github.com/IZZY-Agency/izzy-ds/issues/160)
EXCEPT   web/axe/color-contrast  web Card/default  matched 1 finding  [rendered-exceptions[0] in specs/components/card.md]
```

The summary line then reads `1 suppressed (1 by exception)`. Every run with the spec or rendered stage prints one `EXCEPT` line per exception; a run with neither (the edit hook, `--stage source`) prints none, since it renders nothing an exception could cover. A `pr` run that renders nothing the exception covers prints it `not-judged`. Only a nightly run can show that an exception matches nothing any more: it then reports a `web/rendered-exception-unmatched` finding, which fails its unit. When a check could not tell for an element the exception covers (axe asks for a person's review, or `web/reflow` can't say what cuts it off), the exception is `not-judged` in a nightly run too, with the reason, and nothing fails: keep it. Like any new finding, that exits 1 at `baseline` and `strict` and is only reported (exit 0) at `observe`; see the enforcement levels, design §7.1. An expired, refused or unverified exception (missing evidence) doesn't apply, and its finding counts the same way. Every field, status and limit is in the design, §7.5 "Rendered exceptions".

`web/reflow` (WCAG 1.4.10) can be excepted in the same way. It opens each state and route once more at 320 CSS px wide, in the default look, and fails in three cases:

- **The page scrolls sideways.** The finding names each outermost element past the page's edge, or `html` for what no element accounts for and for an `<html>` with paint containment that is itself too wide. Let it wrap or shrink. WCAG exempts only the part of a page that needs two dimensions (a table, a map, code): put that part in a region that scrolls by itself (`overflow-x: auto`), and it passes with no exception.
- **A text or a control is cut off** at 320 px and whole at 1280, because a box or the page hides its overflow, or because it runs off an edge no scrolling reaches. That edge can be the end of the page, or of a region that scrolls: what overflows a box with `contain: layout` isn't part of what they scroll. Let it wrap, or give the box the width of what it holds. Hiding the overflow of a page that is too wide doesn't make it pass. What is cut off at both widths (a skip link, a closed drawer, the next slide of a carousel) is taken as hidden on purpose, and so is what is `inert`, `aria-hidden`, fully transparent (`opacity: 0`), or in a box of 1 px. A loss above or below counts only inside a box that hides it, never against the window's height.
- **A text or a control is cut off at 320 px, partly in view, and nothing at 1280 px is clearly the same.** The two widths are compared by what an item is: its id or test id when no other element has it, else its element or role with its text or accessible name. Markup that only the narrow page has fails here when a part of it is in view and the rest is cut off. What lies wholly out of view there is taken as parked (a closed drawer, a skip link that waits for the focus).

An exception is for content the page shows another way, such as links that move into a drawer with a button at a narrow width, or a title cut by an ellipsis whose full text is one click away. It needs what every exception needs: the states, the configurations, the element as the finding prints it, a reason that says where the content is, and evidence. A route has no spec, so its finding goes to the baseline: `check --accept <id> --reason '<who decided>: <why>'`.

The unit is an error, not a pass, when the page can't be judged: it throws an uncaught error, a script still moves its layout after 3 seconds, its CSS turns it right to left while `<html dir>` says left to right, or it is too large to measure (more than 20,000 elements, 20,000 text nodes, 50,000 lines of text, 50,000 words in text that keeps its spaces, or 20,000 texts and controls).

#### axe at 320 px

A narrow layout has faults of its own: buttons that move too close together, or a menu button that only it shows. So axe runs at these widths:

| What is rendered | axe runs at | Rule |
|---|---|---|
| a gallery state, in every combination of the tier | 1280 px, and 640 px for the largest text (a 200% zoom) | `web/axe/<rule>` |
| a gallery state, in the default look | 320 px, in a page visit of its own | `web/axe-320/<rule>` |
| a route | nowhere | none |
| a Storybook story | wherever Storybook's accessibility addon renders it, and not at 320 px through izzy-ds | `web/storybook-a11y/<rule>` |

Every WCAG rule of your `a11yLevel` runs at 320 px, not only the rules about size. The findings are in a unit of its own, `…#axe-320`:

- **A fault that is only there at 320 px** is a `web/axe-320/<rule>` finding, and its message starts `at 320 CSS px wide, and not at 1280`. The two widths are compared by rule and by the element as axe prints it.
- **A fault that is there at 1280 px too**, in the same look, is reported once, as `web/axe/<rule>` in the state's own unit. The `…#axe-320` unit's detail counts it.
- **When axe has no result at 1280 px in the same run**, every fault at 320 px is reported, and the detail says that it may be there at 1280 px too.
- **When the page was not at rest at one of the widths** (see below), a fault found only at 320 px is reported without `and not at 1280`, since the moment may be the difference.

At both widths axe judges the page with its entrance animations over: before it reads the page, izzy-ds brings every running animation and transition that has an end to that end, so a text in the middle of a fade-in is judged as it stays. An animation without end keeps running, so what axe finds on an element under one can depend on the moment. A paused animation keeps its frame, and animations inside a frame (`<iframe>`) are left alone.

When such an end starts another animation, that one is brought to its end too, ten times at most. If one still runs then, or the page gives no animation frame within 3 seconds, axe judges the page as it is, and the unit's detail says so.

A state can hold its page's clock back, for example with a fake clock in a test setup. izzy-ds can't tell such a page from one that is only busy, so it waits as long as the visit can spare (less for a page that was ready late), asks a second time half way, keeps what the other checks found, and says what was not judged:

- **No animation frame comes.** The motion check still reports loops and transitions. It does not judge what scales on hover, and the state's own unit says so in its detail (`hover scale: not checked: …`). It waits until 45 seconds into the visit.
- **No timer (`setTimeout`) calls back.** axe waits for one after each of its rules, so it does not run. At 1280 px that is a unit of its own, `…#axe`, which is not-run in every look. The state's own unit passes or fails for the other checks, and its detail begins with `axe did not run`. At 320 px the `…#axe-320` unit is not-run. izzy-ds waits until 20 seconds into the visit, or 30 seconds in the look where the motion check runs.

A unit that is not-run blocks at `baseline` and `strict`. Give the state the browser's own clock, or, at `baseline`, list the unit's id (`…#axe`, `…#axe-320`) in `platforms.web.gaps` with the reason.

A state can also show a frame (`<iframe>`) in which no timer calls back: one with `sandbox` and no `allow-scripts`, as an ordinary embed often has, or one whose own page holds its clock back. axe can't run in such a frame, so izzy-ds leaves the frame out and judges the rest of the page. The unit passes or fails for that, and its detail names each frame that was left out and why. Check by hand what the frame shows, and that its `<iframe>` has a `title`: axe judges neither. A frame that runs no scripts costs a few milliseconds. Those that can run them are asked for a timer at the same time, and share what the page's own timer left of its wait. A frame that can't be read in that time is left out with the frame around it. If that is the page itself, axe doesn't run there, and the unit `…#axe` or `…#axe-320` is not-run. While a state shows such a frame, an accepted exception for a rule of axe there is never called stale.

A result with a step left out is not kept in the cache: when axe did not run, or left out a frame for what it did not do in time, or when the hover step was left out or stopped early (no frame came, its time was up, a dialog covered the corner where it parks the pointer, or the pointer couldn't be parked), or could not hover an element, the next run renders that component again. `--json` marks such a unit with `partial`, and lists what the hover step left out in `unjudged`.

Two things axe does not judge here: a transition that a script starts later, after izzy-ds has looked for running animations, may be in the middle when axe reads the page, and the detail can't say so. And what is shown only during an entrance, such as a label that a script removes at its end, is gone by then.

A page that throws an uncaught error is still judged; its `…#reflow` unit is the error. When axe itself fails, the `…#axe-320` unit is an error.

An exception or a baseline entry for `web/axe/<rule>` does not cover `web/axe-320/<rule>`, nor the other way round, so accepting a fault at one width can't hide it at the other. An exception names the rule as printed, for example `rule: web/axe-320/target-size`.

In a Storybook gallery the detail of each story's `…#reflow` unit says that axe did not run at 320 px.

#### What `web/reflow` does not judge

It measures the page; it doesn't rebuild the browser's layout. A person still looks at:

- content in a frame, in an open shadow root, or under a `clip-path` or a mask. When the page has any, the unit's detail says so;
- content in a closed shadow root. The check can't see that there is one, so the unit's detail says nothing;
- content that only the narrow page has and that lies wholly out of view there. The unit's detail says how many elements;
- content that is cut off at 320 px and could not be judged at 1280, for any reason in this list. The unit's detail says how many elements;
- a text that is mirrored, turned by a transform or written vertically, when no more of it is cut off than its letter spacing. That loss may be the blank after the last letter, and the check doesn't know on which side the browser put it. A larger loss fails. The unit's detail says how many texts;
- a text with letter spacing that is cut off in a box with a 3D transform, or in one that has a `zoom` and is mirrored, turned or written vertically. There the page doesn't say how large that blank is drawn, so no loss is judged, however large. The unit's detail says how many texts;
- a text whose letter spacing adds a length and a percentage (`calc(1px + 10%)`), when it is cut off along its lines. The unit's detail says how many;
- what goes past the padding edge of a box with an `overflow-clip-margin` (under `overflow: clip` or paint containment), or past its content edge when the margin is of the `content-box`: the check can't tell where such a box clips. What stays inside is judged. The unit's detail says how many texts and controls;
- a loss above or below a text that is smaller than a quarter of its font size, since a line's box is taller than its letters. In vertical writing that is a loss at its sides. A text turned by a transform counts as one whose lines run across;
- a text of a font under 2 px that loses half a px or less: that is more than a quarter of its font size, and less than the check can tell. A larger loss fails. The unit's detail counts these with those a script has scrolled out of view, below;
- content whose element is fixed inside an ancestor with a `transform` or `contain: layout`: it is judged against the window, not against that ancestor;
- a button or link whose text is whole while part of its box is cut off;
- a text already shortened at 1280 px, by an ellipsis for example, however much shorter it is at 320;
- content that is transparent when the page loads, such as a section that fades in as it is scrolled to;
- texts or controls that overlap;
- whether content that isn't rendered at 320 px at all can be reached some other way;
- content that a box with `contain: layout` lets out below the end of the page, or of a region that scrolls: no scrolling reaches it there either, but a loss below counts only inside a box that hides it;
- some of what a box with `contain: layout` lets out sideways, where the box or one around it is `position: sticky`, in a page or a region that scrolls sideways. It moves with the scrolling. The check measures it where it is when the page loads: past the farthest the scrolling goes, it fails, since no scrolling brings it nearer. Nearer than that it passes, though it may never come into view. A page that scrolls sideways fails anyway;
- the same past the end of a region that scrolls and is scaled, zoomed, turned or inside an `<svg>`, and past the end of any region, or of the page, that reaches farther than a million px from the window. The browser doesn't tell such an end exactly enough. What runs out of the box towards such an end isn't judged, whether it is lost or not, unless something else cuts it off. The unit's detail says how many texts and controls;
- a loss of that kind that is no larger than what the browser rounds: about 1 px, and at most about 2. A text or a control that only the page at 320 px has, and that shows by no more than about 2 px at the end of such a region, is taken as parked.
- what a script has scrolled out of view in a region that is scaled, zoomed, turned or inside an `<svg>`, or in any region or page, that was scrolled by more than a million px, or lies that far out itself. The browser doesn't tell exactly enough where the scrolling starts, so the check can't tell what scrolling back brings in from what it doesn't. What the region shows is judged, and in a region at its own size so is the rest. The unit's detail says how many texts and controls;
- what is cut off in a box with `position: absolute`, when a box around it that isn't positioned may or may not hold it, and so cut it off, and the browser doesn't say which. It doesn't when the absolute box has a `zoom` of its own, nor for `<body>`, a table or a cell. One with a `transform`, `translate`, `rotate`, `scale`, `perspective`, `filter`, `backdrop-filter`, `transform-style: preserve-3d`, `content-visibility: auto`, or layout or paint containment holds it when it is displayed as a block, list item, flex box, grid, table or cell. What it cuts off is judged where it is drawn at its own size and isn't turned, mirrored or skewed. The browser never says it of an `<svg>` or `<math>` with `position: absolute`; what such a box cuts off of one is judged however the box is drawn. In any other case (one that is scaled, turned or in a `zoom`; such a style in another `display`, as an inline box or a table row; a `will-change`, an `offset-path` or another `contain`) what it cuts off isn't judged, nor what the boxes around it cut off up to the next that is positioned or holds it for sure. What that one and the page's own edges cut off is judged, unless one of the boxes that aren't judged hides or scrolls its overflow: it may hide all of the content, or bring it into view. The unit's detail counts these with the ones above;
- a text or a control that is `position: sticky`, or in a box that is, and that lies before the start side of the window or of a region when a script has scrolled it sideways (in a region, down too): scrolling back moves it by less than it scrolls. Where nothing was scrolled, it is judged. The unit's detail counts these with the ones above;
- what lies before the start side of the window in a page without a doctype whose `<html>` and `<body>` both set an `overflow`: the browser doesn't say how far such a page is scrolled. The unit's detail counts these with the ones above;
- what is cut off at the edge of a box that isn't drawn at its own size and upright, where the browser doesn't tell exactly enough where that edge is. In a box with a border that is scaled, mirrored or turned by 180 degrees, what goes past the border is judged, and what lies within the border's width isn't where it can't be told: for a scaled box that is a small part of the border, for a mirrored one the difference between the borders of two opposite sides. A text or a control that is cut off, and of which nothing may be left but what lies there, isn't judged at all: it may be wholly out of view. In a box with a border that is turned by another angle, slanted or turned in three dimensions, nothing it cuts off is judged. In a scrolling region that is mirrored or turned, nothing outside the part that shows is judged, since the side where its scrolling starts isn't told; what a mirrored one that scrolls one way alone hides the other way is. The unit's detail counts these with the ones above;
- some content in a scrolling region that something around it cuts: a box that hides its overflow, an `<html>` with paint containment, or a side of the page. What no scrolling of the region brings into view is cut off, by its own loss, and what some position of the scrolling shows all of is in view. Each direction is judged by itself, but for scrolling that snaps (below): where the region is cut sideways alone, a control higher than the region is judged as in a region that nothing cuts. Not judged is what lies between the two: a text or a control larger than the part of the region that shows, and a loss of up to 2 px there, which the browser rounds. Nor is what doesn't show as the page loads, where the check can't tell what the scrolling brings in: in a region that is scaled, zoomed or turned, in one whose scrolling snaps in the direction that would bring it in (`scroll-snap-type`, `proximity` too), whichever side of the region is cut, since it may never stop where the content would show, in a region inside another, in a box that is `position: sticky`, and what a box with `contain: layout` lets out of what the region scrolls. In a region that is slanted, or turned by another angle than a quarter, a half or three quarters, what shows as the page loads isn't told either. The unit's detail counts these with the ones above;
- what lies within the border of a cell of a table with `border-collapse: collapse`, or of a cell in no table at all (`display: table-cell` alone), whose borders may collapse too: the browser tells the cell's part of that border in whole px. What goes past the cell is judged. The unit's detail counts these with the ones above;
- a loss of about 1 px at the start of a region or page whose scrolling starts at the right or the bottom (a region that runs from right to left, `writing-mode: vertical-rl`, a reversed flex box): the browser may scroll it one px farther than its start. The unit's detail counts these with the ones above.

One thing can make content fail that is all in view, here and in `web/text-spacing`, and needs an exception: letter spacing in an SVG drawn larger than its own size, since the blank after the last letter is taken off at the size it is written.

A text is judged by its letters, in both rules. The letter spacing after a line's last letter, and a space kept at a line's end, show nothing and don't count as cut off. That holds for text as it is usually drawn, moved or scaled; the list above has the cases where the check can't tell.

#### Text spacing

`web/text-spacing` (WCAG 1.4.12) opens each state and route once more, in the default look at 1280 px, measures it, adds the spacing a reader may set, and measures again. The spacing is WCAG's: line height 1.5, letter spacing 0.12em, word spacing 0.16em, and 2em after a paragraph (`<p>`), each by the text's own font size. A value your page sets higher is kept. The check fails for **a text or a control that is whole without the spacing and cut off with it**, because a box or the page hides its overflow, or because it then runs past the end of what the page or a region scrolls, out of a box with `contain: layout`. It also fails when nothing of it is left in view: its box has shrunk to nothing, or the page takes it away (`display: none`). A text is followed wherever the page puts it. Let the box grow with its text: `min-height` in place of a set height, and no set width.

What is cut off without the spacing too (a title that already ends in an ellipsis, a closed drawer) is taken as meant, and so is what is hidden on purpose, as for `web/reflow`. A box that scrolls keeps what lies within the range it scrolls. What lies before the start of that range is lost, and so is what a box with `contain: layout` lets out past its far end. Both criteria are level AA, so both rules apply at either `a11yLevel`.

An exception is for a text the page shows in full another way, for example a title cut by an ellipsis whose full text is one click away. It needs what an exception for `web/reflow` needs, and a route's finding goes to the baseline in the same way. The unit is an error for the same reasons, and also when the page lets no style sheet in. A content security policy doesn't cause that: the check opens the page with the policy off.

#### What `web/text-spacing` does not judge

A person still looks at:

- content in a frame, in an open shadow root, or under a `clip-path` or a mask. When the page has any, the unit's detail says so;
- content in a closed shadow root. The check can't see that there is one, so the unit's detail says nothing;
- content that is there only once the spacing is added, and cut off, also a text in an element that was there, or the label of a button that showed none. The unit's detail says how many elements;
- a text or control that was whole and that the page then removes from the document, hides by `visibility`, `opacity`, `inert` or `aria-hidden`, or writes anew. The unit's detail says how many elements;
- a text that keeps a spacing of its own below the one added, as one in a `style` attribute with `!important` does. The unit's detail names the property and says how many elements; for the space after a paragraph (`margin-block-end`), how many paragraphs, with a text or without. Where axe runs too (gallery states, not routes), its `avoid-inline-spacing` reports the attribute;
- a text whose letter or word spacing adds a length and a percentage (`calc(1px + 10%)`): how large it is can't be told, so it stays as it is. The unit's detail says how many elements;
- a mirrored, turned or vertical text cut off by no more than its letter spacing, or by any amount under a 3D transform or a `zoom`; what goes past a box with an `overflow-clip-margin`, and a loss smaller than a quarter of the font size across the lines: as for `web/reflow`;
- a text already cut off without the spacing, however much more of it is lost with it;
- content that a box with `contain: layout` lets out below the end of the page or of a region that scrolls, and the other cases of such a box in the list for `web/reflow`;
- what a script has scrolled out of view, a `position: sticky` box there, and an absolute box that a box around it may or may not hold, and what the edge of a box that is scaled, mirrored or turned, or of a cell with collapsed borders, may cut off: as in the list for `web/reflow`. The unit's detail says how many texts and controls;
- content that is transparent when the page loads, and content fixed inside an ancestor with a `transform`, which is judged against the window;
- text that overlaps other text, or runs out of its box with nothing cutting it off;
- the text inside a field, which is judged by its box, and text drawn by CSS (`::before`, `::after`);
- a button or link whose text is whole while part of its box is cut off;
- a font whose own line height (`line-height: normal`) is above 1.5: it is set to 1.5, so its lines get closer together, not farther apart;
- in a script whose letters join, such as Arabic, a loss smaller than the letter spacing: the browser adds none there, and the check takes it off all the same.

### Exit codes

| Exit | Meaning |
|---|---|
| 0 | Everything that ran passed, or was suppressed with a reason. |
| 1 | A finding, or, at `strict`, a check that didn't run (`NOT-RUN`). |
| 2 | An error: a tool is missing or at another version, a tool failed, a file izzy-ds can't check (`.mdx`, `.sass`, `.styl`), or a usage, config or git error. An error can't be baselined. |

A tool missing from `node_modules`:

```text
ERROR    web:compat:stylelint  stylelint is not installed; compat.json requires 17.16.0; install it in .: npm install --save-dev --save-exact stylelint@17.16.0
coverage web  0 source units · 0 components, 0 states, 0 configurations (0 cached) · 0 other units
0 new · 0 baselined · 0 observed · 0 suppressed · 1 errors · 0 not-run (0 blocking) · 0 ci-only → exit 2
```

A tool at another version:

```text
ERROR    web:compat:stylelint-declaration-strict-value  stylelint-declaration-strict-value 1.12.0 installed, compat.json requires 1.12.1; install it in .: npm install --save-dev --save-exact stylelint-declaration-strict-value@1.12.1
```

No web source check runs until the tools match. Note that `npm uninstall stylelint` alone leaves stylelint in `node_modules`, because `stylelint-declaration-strict-value` and izzy-ds declare it as a peer dependency.

## 9. CI

`.github/workflows/izzy-ds.yml`:

```yaml
name: izzy-ds

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  design-system:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npx --no-install izzy-ds check --stage spec freshness source
```

The actions are pinned to the same commits as izzy-ds's own CI. The job needs the tarball committed under `vendor/` (step 1). A fresh clone of the example app ran `npm ci` and this check with `CI=true` and exited 0.

The job doesn't run `izzy-ds build`. It checks the generated files you committed, so a pull request that changes a token without rebuilding fails.

In CI, `--changed` is refused (`--changed is for local runs; use --base <ref> in CI`). `--base <ref>` limits the check to files changed since the merge base with `<ref>`. This workflow checks everything instead.

## 10. Editor feedback (optional)

**stylelint.** A root `stylelint.config.mjs` gives your editor's stylelint the same rules as the check (the editor checks the source only, not the compiled Sass):

```js
export { default } from 'izzy-ds/stylelint/editor';
```

```sh
npx stylelint "src/**/*.{css,scss}"
```

With a raw `padding: 13px` in the CSS module it reports `izzy-ds/registry-only` and `declaration-property-unit-allowed-list`.

**ESLint.** Spread `izzy-ds/eslint/editor` after the Next.js configs in `eslint.config.mjs`. It reuses the plugins `eslint-config-next` registers, so the two load together:

```js
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import izzyDs from "izzy-ds/eslint/editor";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  ...izzyDs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
```

```sh
npx eslint src
```

With another base config that registers the same plugins (by hand, or through another shareable config), use `withConfigs` so the kit reuses them: `import { withConfigs } from 'izzy-ds/eslint/editor'`, then `[...base, ...withConfigs(base)]`.

## Rules for a W1 setup

These rules came out of the W1 build and the first real run.

**1. Leave `platforms.web.options.rendered` unset until you have a gallery.** (`izzy-ds init` sets it for an Astro project and for a Storybook project. A React/Vite app without Storybook has nothing to render states with: `init` sets it up at level `baseline` with a gap for `web:rendered:setup`, so it gets source checks only, and its rendered checks need Storybook or your own `platforms.web.options.rendered`, after which `adopt --level web=strict --reason "<who>: <why>"` plans the raise, which removes the gap.) The option drives the rendered stage: a build, a server and a gallery of component states. Without it, `check --stage rendered` reports `NOT-RUN web:rendered:setup`. Setting it doesn't affect `check --stage spec freshness source`: the rendered stage's tools (`@playwright/test`, and `@axe-core/playwright` for a states page) are required only when the rendered stage runs, and so is Playwright's Chromium (`izzy-ds` never downloads it; the `NOT-RUN web:rendered:browser` unit names the command).

**2. An app in a subfolder: set `packageDir`, and never copy DESIGN.md by hand.** impeccable looks for `DESIGN.md` from each file's folder up to the nearest folder with a `package.json` or `.git`. `izzy-ds build` writes `DESIGN.md` at the repository root, which impeccable can't reach from an app in `app/` with its own `package.json`. So when `packageDir` isn't `"."`, the build also writes a mirror into the app: `<packageDir>/DESIGN.md` and `<packageDir>/.impeccable/design.json`. Commit them with the other generated files; the freshness check covers them.

In this layout izzy-ds is installed in `app/node_modules` and the config is at the root. Run every izzy-ds command inside `app/` (or a folder below it) with `npx --no-install izzy-ds`: it finds the config at the root (see [Where izzy-ds looks for the project](#where-izzy-ds-looks-for-the-project)). From the repository root, `npx` doesn't find izzy-ds, because it isn't installed there.

The build never overwrites a file it didn't write, and never deletes a mirror. It writes a mirror only where there is no file yet, or where the file holds what izzy-ds writes there: the bytes it is about to write, or the root `DESIGN.md` as it is on disk or as committed. If the app already has its own `DESIGN.md`, the build stops before writing anything (exit 2):

```text
izzy-ds build: app/DESIGN.md exists and isn't izzy-ds's mirror; move what you need into DESIGN.md, delete app/DESIGN.md, then run izzy-ds build
```

Do what it says: move the notes you want to keep into the root `DESIGN.md`, then, in `app/`:

```sh
git rm -q DESIGN.md
npx --no-install izzy-ds build
```

izzy-ds writes all of a DESIGN.md's frontmatter: `version`, `name`, `description`, `colors`, `typography`, `rounded`, `spacing` and `components`. Any other key marks the file as someone's own, so the build refuses a file at the mirror's place whose frontmatter has one, even a byte-for-byte copy of the root `DESIGN.md`. With this at the top of `app/DESIGN.md`, the build stops with the same message as above:

```md
---
version: "alpha"
owner: "web-team"
```

A hand edit to the mirror is an error of the check, never a finding a baseline could record:

```text
ERROR    core:freshness:app/DESIGN.md  app/DESIGN.md was edited by hand, so izzy-ds build won't overwrite it: move your changes into DESIGN.md, delete app/DESIGN.md, then run izzy-ds build
```

The build then refuses it with the message above, because the bytes are no longer ones izzy-ds writes there. Do what the message says.

Don't put a DESIGN.md of your own on impeccable's lookup path, or a copy of the generated one anywhere in the work tree. Each fails `web/design-md-copy`, even a copy identical to the generated file, since it goes stale with the next token change: `docs/DESIGN.md isn't generated by izzy-ds any more (or never was); delete it`. Away from impeccable's lookup path, a `DESIGN.md` that isn't an izzy-ds file (an architecture note in `docs/`, with no izzy-ds frontmatter) is left alone. In a consumer, the copies of the home's `DESIGN.md` and sidecar that `sync` writes at the root (and beside a `packageDir` below it) are the generated files: impeccable reads them, and the check vouches for one only when that same run verified it against the pinned artifact: one that differs by a single byte, or that the pinned artifact lists and is missing, is an error, whichever stages or files the check runs on, the edit tier's `check --tier edit --files DESIGN.md` included (`core:freshness:home-artifact` reports it in a whole check, `web:source:design-md:<file>` when that unit doesn't run; never both). The error says what restores it: keep any text you need from an edited copy elsewhere, delete it, then run `sync` and apply its plan (a missing one needs only the `sync`). In a home with a `packageDir` below the root, the mirror the build writes there is vouched for only when it holds what the build generates: an edited one is the `core:freshness:<packageDir>/DESIGN.md` error (or its sidecar's) in every selection, a source-only or edit-tier check included. A copy the pinned artifact doesn't list, or a link named like one, is judged like any other `DESIGN.md`.

In a copy of the example app moved to `app/`, with `"packageDir": "app"`, `"source": ["app/src/**/*"]` and the CSS imports pointed one folder further up, `npx --no-install izzy-ds build` run in `app/` wrote 11 files (the mirror's two included), and the check run there exited 0.

**3. Keep JSX inside `packageDir`.** ESLint runs from the project in `packageDir`. A `.tsx` file outside it is an error until you take it out of `source`. With `"packageDir": "app"` and `shared/**/*` in `source`:

```text
ERROR    web:source:eslint:shared/Badge.tsx  outside packageDir app: ESLint runs from the project there, so izzy-ds does not lint this file
→ exit 2
```

**4. Put `data-brand` and `data-theme` on `<html>`.** The token blocks are written for the root element. On a nested element they give wrong values in some cases. Measured in Chrome on the built app, reading `--fx-color-text-default` (Next.js shortens the colours: `#333` is `#333333`):

| System setting | Attributes | Value | Right? |
|---|---|---|---|
| light | none | `#333` | yes |
| light | `<html data-theme="dark">` | `#fff` | yes |
| light | `<html data-brand="fixture-b">` | `#003` | yes |
| dark | none | `#fff` | yes |
| dark | `<html data-theme="light">` | `#333` | yes |
| dark | `<html data-brand="fixture-b">` | `#ffc` | yes |
| dark | `<div data-theme="light">` inside the page | `#fff` | no: the dark value stays |

## Known limits

- **The rendered checks need a gallery and a browser.** Accessibility in the browser, the pseudo-locale pass for hard-coded strings, looping animations, reflow, text spacing and screenshots run only when `platforms.web.options.rendered` is set, a spec lists web, the gallery shows its states and Playwright's Chromium is installed; otherwise `izzy-ds check --stage rendered` reports a `NOT-RUN` unit that says which. Screenshots compare on linux only (the pinned Playwright image); record them there with `izzy-ds web update-screenshots`.
- **`doctor` reports and fixes nothing.** `izzy-ds doctor` lists what is stale, missing or out of date and how ready each platform is for the next level; each problem names the command that fixes it. Without `--rendered` izzy-ds starts no project build and writes nothing of its own into the project; code the project supplies to its own compiler (a Tailwind plugin) can still have effects. A source check that needs a build (only Android and iOS have such checks) is listed as not verified. With `--rendered` it runs the rendered stage as `check` does, so the project's rendered build writes its own output and the stage its run folders in the ignored `.izzy-ds/cache/`, while `doctor` itself writes no config, baseline or last report. A missing config is reported with the `init` command that sets the project up.
- **CSS-in-JS isn't checked** (spec §7.1a): styled-components, Emotion, Stitches, Linaria, goober, styled-jsx, vanilla-extract and Panda CSS. The example app uses none, and this guide doesn't cover one. If you add one, its styles are not checked, and W1 doesn't warn you.
- **Unsupported files are errors**, not skips: `.mdx` markup, and `.sass`, `.styl` and `.sss` stylesheets. Keep them out of `source`.
- **Tailwind.** Tailwind's default-scale classes (`p-4`, `font-semibold`) fail as `web/tailwind-off-scale`, with the token classes to use. `izzy-ds check` compiles each class with your own Tailwind and fails raw values, so utilities that carry their own value (`rounded-full`, `border`, `p-px`, `duration-150`, `transition`, `max-w-3xl`, `container`) fail too. A class string outside a class attribute, class directive or class helper (`clsx`, `cn`, `cva`, `tv`, …, or one you list in `platforms.web.options.classHelpers`), such as a constant passed to `className` later, isn't checked.
- **Opacity modifiers** (`bg-action-primary/50`) fail until you declare an alpha token. This is the current ruling and may change.
- **The required standard tokens** (spec §5.2) aren't enforced in W1.
- **Gaps** are refused at `strict`. At `baseline`, a gap for each `NOT-RUN` rendered unit (`web:rendered:setup`, for a project with no rendered options) lets a plain `izzy-ds check` exit 0.
- **`npm audit`** reports advisories in two of izzy-ds's dependencies. [Dependency advisories](../security/dependency-advisories.md) says why they are accepted.

## Committed `node_modules`

izzy-ds runs only installed tools. While a tool runs, code inside the git work tree may load only from a `node_modules` folder that git doesn't track. A `node_modules` folder committed anywhere in the work tree (or in a submodule, or in a work tree around it above the project, such as the main checkout around a linked worktree) is refused, and the refusal names the way out. With `stylelint-declaration-strict-value` committed by `git add -f`, the check exited 2 with:

```text
ERROR    web:compat:stylelint-declaration-strict-value  izzy-ds won't load stylelint-declaration-strict-value: node_modules/stylelint-declaration-strict-value is committed to git (code there could run while checks run); untrack it with git rm -r --cached ':(top)node_modules/stylelint-declaration-strict-value', then delete node_modules/stylelint-declaration-strict-value and reinstall your dependencies
```

When the project isn't at the repository's top (a folder below it, or a submodule whose parent repository commits `node_modules`), the refusal names where to run the command, `(in <folder>)` right after it, and the folder to delete by its full path.

Untracking alone isn't enough: `git rm --cached` leaves the committed files on disk, untracked, where they count as installed. Untrack the folder, commit, then reinstall: `npm ci` deletes `node_modules` and installs it again from the lockfile. After that, the check exited 0 again:

```sh
git rm -r --cached ':(top)node_modules/stylelint-declaration-strict-value'
git commit -m "Stop tracking node_modules"
npm ci
```

## What W2 adds

W2 builds the rest of Plan 4 and the setup command from Plan 3. Three parts are built:

- the rendered stage: axe accessibility checks on each component state, through Playwright on a states page or through Storybook's accessibility addon, and the other checks that [the stage's table](#the-w1-command) lists, with `izzy-ds web update-screenshots` for the screenshots;
- `izzy-ds init`, which plans and writes the files this guide makes by hand: the config, the tool installs, the editor configs, a states page or Storybook decorator, and the CI workflow. Its install steps also set `platforms.web.options.rendered`, so the rendered stage has its gallery and tools. [Get started on a web project with izzy-ds init](web-getting-started.md) follows it.
- the web adoption scan: `izzy-ds adopt` with no flags writes only `.izzy-ds/adoption-report.md`, and `izzy-ds adopt --propose` proposes tokens from the values it finds.
