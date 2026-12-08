# Set izzy-ds up on a new web project

Use this when a developer wants izzy-ds in a project that has no design system source yet. It ends with `init`, `build` and `check` exiting 0.

You and the developer split the work. The commands plan and apply. The developer decides the brand, the locales and the accessibility level. You write down what they decide. You never make a value up to get past a step.

Read `../SKILL.md` first: its hard rules apply to every step. Run each command the way the last line izzy-ds printed names it. Below, `npx izzy-ds <command>` is the short form.

## Before you start

- The project is a git repository, and its root is the top of the work tree. Run the commands from the root, or pass `--root <root>` as the printed line does.
- Ask the developer now for what step 6 needs: the role (`home` for a new project that owns its tokens), the locales, the source locale and the accessibility level (`AA` or `AAA`). Optionally the code owners.

## Steps

1. **Plan the wiring.** Run `npx izzy-ds init`. It writes `.izzy-ds/plan.json` and `.izzy-ds/plan.diff` and nothing else, and it prints the apply line. Pass `--agents` (comma-separated: `claude-code`, `codex`, `cursor`) to name the agents. Without it, izzy-ds uses the ones it detects. If the plan has conflicts, `init` exits 1: tell the developer what the `conflict:` lines say. Do not apply.
2. **Get approval, then apply.** Show the developer `.izzy-ds/plan.diff`, including its hooks section. When they approve, run the `next:` line `init` printed, exactly, with the digest it names. That line installs izzy-ds as an exact dev dependency, copies this skill and impeccable into the agent skill folders, and writes the AGENTS.md block. If `apply` stops to ask for a confirmation you cannot give, add `--yes` only after the developer has approved the diff. From here on, run izzy-ds the way the apply's last printed line names it.
3. **Write PRODUCT.md.** Run `/impeccable init` in the agent chat. It is a skill, not a shell command. It asks the developer about the product, its platforms, its locales and its accessibility level, and writes `PRODUCT.md`. If `PRODUCT.md` is missing when you reach step 6, `init --scaffold` exits 2 and prints `izzy-ds init: PRODUCT.md is missing. impeccable writes it: type /impeccable init in your AI agent's chat (not in a terminal), answer its questions about the product, its platforms, locales and accessibility level, then run init --scaffold again`. Do that, then run the step again.
4. **Write the proposal.** Create `.izzy-ds/adoption/proposal.json`, following `../reference/proposal.md`. A new project has no source to scan, so nothing makes this file for you:
   - The file holds decisions. Ask the developer for each value, one at a time: the token source's `name`, the `brand`, each palette colour and its slot name, and which semantic colour each slot fills in each appearance. Use impeccable's new-work flow with the developer, or an existing brand file they point you to (a style guide, a DESIGN.md, a design tool export). Copy values from it, never from memory. Do not suggest a colour.
   - Map every appearance the product has (`light`, `dark`, `high-contrast`, `dark-high-contrast`). One is enough. Every mapped appearance names the same semantic tokens.
   - Each colour is one cluster with one member. Leave the member's `name` out, and set its `platform` to `design-md`: the value is a decision, not a CSS variable the app has. (A web member that has a `--x` name makes `init --scaffold` write a project alias `--x`.) Set `file` to the file that holds the value: the brand file the developer gave you, or, for a value they only told you, a note you write first (for example `docs/brand.md`: each value and the slot it fills) and they read. izzy-ds does not open `file` or `line`, and a path that does not exist passes. The page prints them as "From `<file>`", so a wrong one misleads the developer who reads it. Leave `line` out when the value has no line.
   - Leave every `approved` as `false` and every `skip` as `false` for now.
   - The page lists the required standard names that nothing maps yet. `init --scaffold` does not refuse the proposal for leaving them out. Go through the list with the developer and add the ones they decide on.
5. **Show the page, then record the approval.** Run `npx izzy-ds init --page`. It writes `.izzy-ds/adoption/proposal.html`. The page is read-only: it has no button and saves nothing. The developer reads it: each value with a swatch, its name, the file it came from, and the appearance mappings. When they have said yes to a cluster, set its `approved` to `true`. When they say no, set `skip` to `true`. Do this only on their word, for each cluster. Run `npx izzy-ds init --page` again after a change, so the page they read matches the file.
6. **Plan the setup.** Run `npx izzy-ds init --scaffold` with these four flags, which it requires:
   - `--role <role>`: `home`, `consumer` or `both`. The developer's answer; `home` for a new project.
   - `--locales <list>`: the BCP 47 locales, comma-separated. From PRODUCT.md and the developer.
   - `--source-locale <tag>`: the locale the source strings are written in. The developer's answer.
   - `--a11y <level>`: `AA` or `AAA`. From PRODUCT.md and the developer.

   Add `--agents <list>` as in step 1, and `--owners <list>` if the developer named code owners (`@user`, `@org/team` or an email). With a missing flag it exits 2 and says which one. If the proposal is not ready, it exits 2 and lists every problem: fix `proposal.json` with the developer, then run it again. Show them `.izzy-ds/plan.diff`. It holds the token source, the config, the CI workflow, the hook files and the web install steps.
7. **Apply the setup.** After approval, run the `next:` line it printed. The apply installs the web tools and runs the first `build`. Its last lines are next steps; do the ones that are built (below) and skip the rest.
8. **Build and check.** Run `npx izzy-ds build`, then `npx izzy-ds check`. `build` exits 0 when it wrote its files. `check` exits 0 when nothing blocks. On a project that already has components, it exits 1 until each has a spec (next section). Read what it prints. Do not weaken the check to get a 0. `build` writes the generated files: never edit them.

## After the scaffold

Do these with the developer:

- **Foundations.** Draft `specs/foundations/*.md` (color, typography, spacing, motion, elevation, accessibility, i18n) with them. Each file names the standard tokens it covers. Their values are designed with the developer.
- **Codex hooks.** If Codex is wired, the developer opens `/hooks` in Codex and approves the izzy-ds and impeccable hooks.
- **Branch protection.** The developer turns on "Require review from Code Owners", so CODEOWNERS can block a merge.
- **Trust.** If the plan wired a Claude Code or Codex hook, ask the developer to run the `trust` line it printed in a terminal: it shows what it records and asks them to type `trust`. Never run it yourself and never answer its question. In this version the hook itself checks nothing yet.
- **The first component.** There is no new-component playbook in this version. What setup wrote is the spec template at `.izzy-ds/templates/specs/component.md`. For each existing component the project's `check` names (`web/component-without-spec`), copy the template to `specs/components/<kebab-case-name>.md`, and fill every field with the developer, from the component's real code. Do not leave a `__PLACEHOLDER__`. Run `npx izzy-ds build`, which rewrites `specs/index.md`, then `npx izzy-ds check`. The rendered stage may report `NOT-RUN` units that say what the component needs next (a gallery file and a states file). Their text names the path. Follow it. On Astro the kit's states page renders each gallery file in a bare document with none of the project's layouts, so a gallery file that needs the project's global stylesheets (token CSS, fonts, base styles) imports them itself, or renders inside one frame component that does. Do the same for each further component. The web getting-started guide in the izzy-ds repository walks one through, SkipLink on Astro.

## In a consumer repository

A consumer repository takes its tokens, PRODUCT.md, DESIGN.md and foundations from a home repository. Skip steps 3, 4 and 5 and the foundations. After step 2, run `npx izzy-ds init --scaffold --role consumer --home <url>#<ref>` with `--locales`, `--source-locale` and `--a11y`. `<url>#<ref>` is the home's git URL and the release tag the developer names. The setup mirrors the home's verified artifact and pins its commit and digest in `.izzy-ds/config.json`. To move the pin later the command is `sync --ref <tag>`. A consumer's specs come from the home too: its checks read them from `.izzy-ds/home/specs`, the mirror, never from its own `specs/`. So for the first component, write the spec in the home repository as **The first component** says (there: copy the template to `specs/components/<kebab-case-name>.md`, fill it in, `npx izzy-ds build`, `npx izzy-ds check`), commit it and tag a new release `izzy-ds-home@<version>`. Then, in the consumer, run `npx izzy-ds sync --ref izzy-ds-home@<version>` and apply its plan, then `npx izzy-ds check`. The rest is as above.
