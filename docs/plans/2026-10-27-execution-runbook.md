# izzy-ds — execution runbook

<!-- Status: plans approved by IZZY on 2026-10-27. Execution waits for IZZY's explicit "start". -->

How the seven plans in this folder get built. The design is `docs/design/2026-10-26-izzy-ds-design.md`; the plans are `2026-10-26-plan-0…6-*.md`.

## Method

**Subagent-driven development** (superpowers `subagent-driven-development`):

- Each task gets a fresh implementer, then a task review covering spec compliance and code quality.
- Each plan ends with a whole-branch review on the most capable model.
- Each stream's PR then gets a Codex review before merge.

One controller session coordinates every stream. Progress lives on disk, not in the conversation: each worktree has a ledger at `.superpowers/sdd/<plan>/progress.md`, which is git-ignored.

The pre-flight conflict scan for every plan was run on 2026-10-27, before the start, and its tables live in the main checkout's `.superpowers/sdd/<plan>/preflight.md`:
- It found 17 blockers, 70 major findings and 141 minor ones.
- Every finding was ruled on and applied to the plans before the start. Each pre-flight file ends with "Rulings applied", one line per finding.
- When a stream starts, its pre-flight file is copied into that worktree's ledger as the recorded pre-flight scan.

Plan 0's own task order is 1, 2, 3, 5, 4, 6, 7, 8, 9: Task 5 (safe file access) runs before Task 4 (config). Task numbers are kept because other plans cite them.

## Streams and worktrees

| Stream | Plan | Branch | Worktree |
|---|---|---|---|
| 0 | Shared foundations | `feat/plan-0-foundations` | `../izzy-ds-wt/plan-0` |
| 1 | Token engine | `feat/plan-1-tokens` | `../izzy-ds-wt/plan-1` |
| 2 | Specs and check | `feat/plan-2-specs-check` | `../izzy-ds-wt/plan-2` |
| 3 | Install and lifecycle | `feat/plan-3-lifecycle` | `../izzy-ds-wt/plan-3` |
| 4 | Web adapter + Astro example | `feat/plan-4-web` | `../izzy-ds-wt/plan-4` |
| 5 | iOS adapter + SwiftUI example | `feat/plan-5-ios` | `../izzy-ds-wt/plan-5` |
| 6 | Android adapter + Compose example | `feat/plan-6-android` | `../izzy-ds-wt/plan-6` |

**Wave 0:** Stream 0 runs alone. Everything else imports its types and registries.

**Wave 1** starts once Plan 0 is on `main`. Streams 1–6 run in parallel, each in its own worktree, and wait only at the gates below.

Within one stream, tasks run one at a time, because they share a worktree. Across streams, tasks run at the same time.

### Milestone merges

The cross-plan gates name tasks, not whole plans. So a stream merges to `main` as soon as it finishes a task another stream is waiting on, rather than only at the end of its plan:

- open a PR
- rebase on `main` first
- run a Codex review if the change is substantial
- merge
- every other stream rebases

### Gates

A task in the left column starts only once the tasks on the right are on `main`.

| Waiting task | Needs on `main` |
|---|---|
| Plan 3 Task 1 | Plan 2 Task 4 (test support, `CommandIO`) |
| Plan 3 Task 7 | Plan 2 Tasks 1–2 |
| Plan 3 Task 8 | Plan 1 Tasks 3 and 9, Plan 2 Task 2 |
| Plan 3 Task 11 | Plan 1 Tasks 1, 2, 3, 6, 11 and 12 |
| Plan 3 Task 12 | Plan 1 Task 3, Plan 2 Task 1 (templates) |
| Plan 3 Task 13 | Plan 2 Task 8 |
| Plan 3 Task 18 (skill, runs last in Plan 3) | Plan 3 Tasks 13–17, 22 and 23, and Plans 1 and 2 complete |
| Plan 3 Task 18 | unslop Task 5 (`skills/izzy-ds/unslop.md`, `docs/plans/2026-11-01-unslop.md`) |
| Plan 5 Task 5, Plan 6 Task 8 | unslop Task 2 (`src/check/copy-tells.ts`, `docs/plans/2026-11-01-unslop.md`) |
| Plan 5 Tasks 4 and 14 | Plan 3 Task 20 (`write-native-manifest.mjs`, `release.yml`) |
| Plan 5 Task 10 | Plan 3 Tasks 1 and 6 |
| Plan 6 Task 15 | Plan 3 Task 20, and Plan 6 Task 17 (`kit-files.json`) |
| Plan 3 Tasks 21–23 | Plan 2 complete |
| Plan 4 Task 15, Plan 5 Task 10, Plan 6 Task 11 | Plan 3 Task 6 (`ciInstallSteps`) and Task 3 (`PM_COMMANDS`) |
| Plan 4/5/6 token-output tasks | Plan 1 Task 5 (Style Dictionary harness) |
| Plan 4/5/6 rendered-stage tasks | Plan 2 Task 4 (`renderedUnitId`) |
| Plan 4 Tasks 17–18 | Plan 4 Task 16 and Plan 2 complete |
| Plan 5 Tasks 12–13 (example) | Plan 4's example merged (Tasks 17–20) |
| Plan 6 Task 18 onwards (example) | Plan 1 Task 9 (`build`), Plan 4 Task 17 (IZZY tokens and fonts), Plan 6 Task 11, and Plan 5's example merged |

**Example merge order: Plan 4 → Plan 5 → Plan 6.** Each later plan re-attests the specs it edits.

### What can start the moment Wave 1 opens

- Plan 1 Tasks 1–5
- Plan 2 Tasks 1 and 4
- Plan 4's tasks that need only Plan 0
- Plan 5's Swift checker and test kit
- Plan 6 Stream B (the Kotlin rules)

## Models

Every dispatch names its model explicitly.

| Role | Model |
|---|---|
| Implementer, default | Sonnet |
| Implementer, transcription-only tasks (complete code given in the plan) | Haiku |
| Implementer, design-heavy or security-critical | Opus: Plan 0 Tasks 5–6; Plan 1 Tasks 1–3; Plan 2 Tasks 5 and 8; Plan 3 Tasks 2, 17 and 21; Plan 5's Swift checker; Plan 6's rules core and both engines; every spike |
| Task reviewer | Sonnet; Opus for the security-critical tasks above |
| Fix rounds 4–5 | One tier above the implementer that got stuck |
| Final whole-branch review per plan | Opus |

## Codex review per stream PR

Following IZZY's rule: substantial or critical changes get a Codex review, and docs-only PRs get none.

| Stream | Effort | Why |
|---|---|---|
| 0 | xhigh | Contained file writes and escaping are the security base for everything |
| 1 | xhigh | Token resolution and generated code |
| 2 | xhigh | CI gating, the baseline and attestations (data integrity) |
| 3 | xhigh | Writes into user repos, hooks, trust store, release pipeline |
| 4 | xhigh | Large adapter, rendered checks, example |
| 5 | xhigh | Native checker binary, Xcode project edits |
| 6 | xhigh | Native rules, tool downloads, Gradle integration |

Every Codex finding is fixed or explicitly justified on the same PR before merge.

## Merge flow

For every PR: rebase on `main` → PR → Codex → fixes → squash-merge → pull `main` → other worktrees rebase.

At the end of each plan: delete its branch (local and remote), remove its worktree and SDD workspace, stop any process it started, and confirm `git worktree list` and `git branch` show nothing left of it.

## Prerequisites

Checked on 2026-10-27.

| Item | Status | Needed by |
|---|---|---|
| Node ≥ 22.20, npm ≥ 11.5.1 | ✅ Node 22.23.0, npm 12.0.2; `fnm` is available for `.nvmrc` 24 | all |
| pnpm, yarn, corepack | ✅ installed | Plan 3 tests |
| Style Dictionary 5.7.1 | ⏳ installable after about 2026-10-27 13:48 UTC (npm `min-release-age = 3`) | Plan 1 Task 1 |
| Xcode 27.0, iOS 27.0 runtime, iPhone 17 simulator | ✅ installed. The active developer dir is the Command Line Tools, so commands set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` (no `sudo` needed) | Plan 5 |
| SwiftLint 0.65.1 | Fetched by the kit's tools package (Plan 5) | Plan 5 |
| JDK 21 | ✅ OpenJDK 21.0.13 via Homebrew `openjdk@21` (keg-only; commands set `JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home`). Temporary: removed when Plan 6 is finished | Plan 6 |
| Android SDK, emulator, API 35 system image | ✅ at `~/Library/Android/sdk` (`ANDROID_HOME`): platform-tools, emulator, `platforms;android-37.0`, `build-tools;37.0.0`, `system-images;android-35;google_apis;arm64-v8a` (local Apple-silicon image; CI keeps x86_64). Temporary: removed when Plan 6 is finished | Plan 6 |
| Free disk space | ✅ 28 GB free on 2026-10-28 after the Android install (it was 7.9 GB before) | Plans 5–6 locally |
| GitHub repo | Private, in an org on the **Free** plan. No branch protection, rulesets or environment protection on private repos. Actions: 2,000 included minutes a month, macOS at $0.062/min beyond that; standard runners are free for public repos. The `xcode-27` runner label exists (preview, arm64) | CI, release |
| npm login | Only needed for the first manual publish | release |

## Open owner decisions before the start

1. **Android tooling: decided.** JDK 21 and the Android SDK were installed locally on 2026-10-28 and are removed when Plan 6 is finished.
2. **CI while private:** run the macOS and emulator jobs only on manual dispatch until the repo is public; or accept the Actions cost; or make the repo public earlier.
3. **Example calls: decided by IZZY on 2026-10-28** (design doc §10): iOS typography option B, the Space Grotesk exception, a curated 12 of the 16 services, and the CTA pointing to the contact page.
