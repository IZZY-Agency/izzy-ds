# The token proposal

`.izzy-ds/adoption/proposal.json` is the brand's decisions, written down so `init --scaffold` can turn them into the project's token source. `init --page` shows it to the developer. Everything in it is a decision of the developer, or a value the project already holds. izzy-ds never fills one in.

The file is strict JSON. A key that is not listed here is refused, and so is a value of the wrong type. `init --page` and `init --scaffold` read it with the same reader, so a file that renders is well formed. Whether it is ready to write is a second check, which only `init --scaffold` makes (see "What `init --scaffold` requires").

## Proposal

The whole file.

| Key | Type | Meaning |
| --- | --- | --- |
| `version` | the number `1` | The file format. Always `1`. A key added to version 1 later is optional, so an older file still reads (`origin`). |
| `name` | string or `null` | The name of the token source (the resolver). `init --scaffold` refuses an empty or `null` name. The developer chooses it. |
| `brand` | string or `null` | The brand context. It names the file `tokens/brands/<brand>.tokens.json`. Lowercase letters, digits and `-`, starting with a letter. The developer chooses it. |
| `clusters` | array of `ProposalCluster` | One entry per candidate token. |
| `unparsed` | array of `ProposalMember` | Values the kit could not read as a token value. Nothing reads them but the page. On a new project this is `[]`. |
| `appearances` | object | Per appearance (`light`, `dark`, `high-contrast`, `dark-high-contrast`), an object that maps a semantic colour token to a palette slot, for example `"color.text.default": "palette.ink"`. |

An appearance with no mapping is the same as an appearance left out. At least one appearance needs mappings. Every mapped appearance maps the same set of tokens. A semantic token name has two or more segments and never starts with `palette.`. A slot must be the `proposedName` of an approved colour cluster.

## ProposalCluster

One candidate token: a value, the places it came from, and the decision about it.

| Key | Type | Meaning |
| --- | --- | --- |
| `id` | string | `<kind>:<representative>`, for example `color:#101219`. Unique in the file. Keep it stable: a later `init --page` or a re-run matches a saved decision by id. |
| `kind` | `color`, `dimension`, `fontFamily`, `fontWeight`, `typography` or `other` | The family of the value. Every member's `type` belongs to this kind. |
| `section` | `palette`, `type`, `spacing`, `radius` or `unclassified` | Where the page lists it. A colour is `palette`. |
| `representative` | string | The value that stands for the cluster. Write it the way the id has it. |
| `members` | array of `ProposalMember`, at least one | Where the value is written down. `init --scaffold` writes the value most members share (the lowest in code point order on a tie). On a new project give a cluster one member with one value. |
| `proposedName` | string or `null` | The token name. A colour is a palette slot, `palette.<slot>`. Any other kind is a plain token name that does not start with `palette.` or `color.`. The developer decides it. `init --scaffold` refuses an approved cluster with `null`. |
| `standardName` | string or `null` | The standard token the members' own names clearly point to. `null` when none does. On a new project it is `null`. |
| `tier` | `primitive` or `semantic` | A colour is always `primitive`. Other kinds are `semantic` by default. |
| `approved` | `true` or `false` | The developer's yes for this cluster. Set it only after they have said it. |
| `skip` | `true` or `false` | The developer's no: leave this cluster out. A cluster is never both approved and skipped, and `init --scaffold` refuses one that is neither. |
| `origin` | `scan` or `hand`, optional | Where the cluster came from: `scan` when `adopt --propose` wrote it, `hand` when the developer or you added it. Write `hand` on every cluster you add. A later `adopt --propose` keeps a `hand` cluster exactly as saved. A cluster without `origin` (a file from an older izzy-ds) is read as unknown: kept as saved, never dropped, and listed for review when the scan no longer finds its value; when the scan now gives its id to a cluster of other values (a font stack saved under an id an older izzy-ds gave two stacks), it is kept under the id `<its id> (saved)` (`(saved 2)`, and so on, while that is taken), with its name and approval, and the review names both clusters. The page marks a `hand` cluster "added by hand". |

## ProposalMember

One place a value is written down.

| Key | Type | Meaning |
| --- | --- | --- |
| `type` | a DTCG type: `color`, `dimension`, `fontFamily`, `fontWeight`, `duration`, `cubicBezier`, `number`, `strokeStyle`, `border`, `transition`, `shadow`, `gradient` or `typography` | The kind of value. All members of a cluster share one type. |
| `value` | string | The value as written, for example `#101219`. This is what `init --scaffold` writes into the token source. It must be one that can be written as the member's DTCG `type`. |
| `file` | string | A repo-relative path with `/` separators. No leading `/`, no `..`. izzy-ds does not open it and does not check that it exists. The page prints it as "From `<file>`", so name the file where the value is written down. For a value the developer decided, name the file that records the decision. Never name a file that does not hold the value. |
| `line` | positive integer, optional | The line in `file`. The page prints `file:line`. Leave it out when the value has no line. |
| `name` | string, optional | The name the value has where it is written, for example the CSS variable `--color-ink`. A member with `platform` `web` and a name written like `--color-ink` makes `init --scaffold` write a project alias of that name, pointing at the token. So give a `name` only when the app really has that CSS variable. Leave it out for a value the developer decided. |
| `platform` | `web`, `ios`, `android` or `design-md` | What kind of file `file` is: app source for a platform, or a design document (`design-md`: DESIGN.md or any brand or style-guide file). A value the developer decided, written in a brand file, is `design-md`. |

## What `init --scaffold` requires

`init --scaffold` reads the file when the project has no token source yet (no `tokens/` resolver). It refuses, and lists every problem it found, when:

- `name` or `brand` is missing or not valid;
- a cluster is neither approved nor skipped, or is both;
- an approved cluster has no name, or its name is not valid for its kind, or two names collide;
- no appearance maps a colour, or a mapped appearance lacks a token another one maps;
- an appearance maps a token to a slot that is not an approved palette slot.

It does not read `file` or `line`. It does not refuse a proposal for leaving out the required standard names; the page lists those under "Required standard names not mapped yet". Map them with the developer.
