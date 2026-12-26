# Plan 3 — Install, lifecycle, agent workflow, security and distribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the plan → approve → apply engine, every lifecycle command (`init`, `adopt`, `apply`, `sync`, `update`, `migrate`, `doctor`, `remove`, `trust`, `hook`), the agent workflow (AGENTS.md block, skill, per-edit hook, impeccable install), the home artifact, and the distribution routes (npm, `npx skills add`, Claude Code plugin, release workflow).

**Architecture:** All lifecycle code lives in `src/lifecycle/`. A planning command builds `ApplyStep[]` from small pure builders plus each adapter's `installSteps`, runs them through `finalizePlan` (collisions, the ownership table), and writes only `.izzy-ds/plan.json` and `.izzy-ds/plan.diff`. Only `applyPlan` touches project files, in a staged, journaled, resumable transaction. Plan 0 (`homeLayout`, `HOME_DIR`, `packageRoot`, `verifiedNativePath`, `trustExecutables`, `PackageManager`), Plan 1 (`generateAll`, `loadTokenSource`, the token kit files) and Plan 2 (`runCheck`, `parseSpec`/`loadSpecs`, the baseline, `attest`) are consumed directly, and the tasks that call `runCheck` run after Plan 2 merges.

**Tech Stack:** Plan 0's stack, plus:
- diff 9.0.0, for unified diffs (bundled types)
- culori 4.0.2 with @types/culori 4.0.1, for colour parsing and distance
- semver 7.8.5 with @types/semver 7.8.0
- cross-spawn 7.0.6 with @types/cross-spawn 6.0.6, to run `run` steps without a shell on every OS. It resolves Windows `.cmd` shims such as `npx.cmd` (README checked on 2026-10-26; tag `v7.0.6` is commit `337ec4c5057b5e271ad452f4443b6c2d60856e0a`).

Globs use `node:path` `matchesGlob` (stable since Node 22.20.0, the engines floor). A glob is expanded only through Plan 0's `expandRepoGlobs`, which walks the repo with `fs.promises.readdir` and never enters a symlinked directory; no glob reaches `fs.promises.glob`. Home fetches use the git CLI. In CI only, @anthropic-ai/claude-code 2.1.310 runs `claude plugin validate`.

**Spec:** `docs/design/2026-10-26-izzy-ds-design.md` (§8, §9–9.6, §12, §13). It builds on `docs/plans/2026-10-26-plan-0-foundations.md`, `…-plan-1-tokens.md` and `…-plan-2-specs-and-check.md`, whose names and types are used here unchanged.

## Global Constraints

- Every Plan 0 Global Constraint applies:
  - exact dependency pins
  - every write through `src/core/safe-fs.ts`, and every delete through `removeFileSafe`. The only exceptions are the files on Plan 0's `WRITE_ALLOWLIST` in `test/repo/hygiene.test.ts`. Plan 3 adds four entries there, one line each with its reason:
    - `src/lifecycle/user-dir.ts`, for the per-user izzy-ds folder outside every repo: `mkdir` of its parent (`$XDG_CONFIG_HOME`, `~/.config` or `%APPDATA%`), one level at a time on the path `mayUse` resolved, and `rmdir` of a level the run made, while empty and still its own, when the check after making it fails (round 15), `mkdir`/`chmod 0700` of the state folder itself (`ensureUserStateDir`, which refuses a symlinked one rather than `chmod` its target), `mkdir`/`rmdir` of its lock folders (the record locks `withUserStateLock`, Task 2; the per-repo apply lock `withApplyLock`, Task 3), `rename` of a lock folder (into place with its owner inside, and away to release it) and of a record file from its lock folder into place, `unlink` of a symlink planted at a lock's temp name (never followed), and `chmod 0600` of a record file it has just written inside that folder, never a file anywhere else (`writeUserStateFile`, Task 3: `writeFileSafe` creates files with the umask's mode, 0664 under umask 002, which `checkUserStateFile` refuses). The plan record, the pending record and the trust file all live in it, and their writers call this one helper. Ownership (Task 3, rounds 12 to 15): two questions, each decided in one place that every caller asks (round 15). (a) A transaction records at begin who began it: the uid, its user name (absent when the uid has no passwd entry; kept for a person reading it, never used for a way out), its gid, the absolute path of the per-user folder holding its record and that folder's identity (`<dev>:<ino>`, and `:<birth time>` where the file system keeps one: APFS, and ext4 through statx; round 16), in the journal's `pending` (`uid`, `user`, `gid`, `stateDir`, `stateId`) and in `.izzy-ds/staging/<hex>/.izzy-ds/owner.json`, so each survives the loss of the other, and the per-user record is written before any staging folder; at begin, before the first step, staging also gets a copy of the steps, `.izzy-ds/staging/<hex>/.izzy-ds/transaction.json` (what the record holds for a rollback: each path's copy, its digest at plan time and the states the apply leaves it in, its mode, the manifest's digest, the folders the apply creates and the kit files, naming its own digest; round 16), so a transaction whose record is lost or out of reach can still be rolled back by --rollback's rules; round 17, row 4: whenever results are recorded (after a run step, and the manifest's before it is saved), transaction.json records the same results in the same order under the same write rules (0644 before its rename, under its derived temp name, never through a link), written first and the record after it, so it holds every state the apply has left each path in, and the owner's own rollback also counts a state transaction.json lists for a path its record lists (when that copy is izzy-ds's own, of the same backups, in a folder no other uid could write): a stop between the two writes never makes the apply's own change look like a team edit, whichever copy a later rollback reads (a stop after a command and before either write keeps its change as a conflict, listed with its copy, as a stop while it runs does); the journal, owner.json and transaction.json are 0644 and their folders 0755 whatever the umask, and every staging copy and every restore has the mode its file had when the apply began (the record's `modes`), each file's mode set on its temp file before it is renamed into place. (b) Whose a transaction is, is decided by `ownerOf` (apply.ts), and every gate, refusal, way out and sweep is built from its one answer. This run's own record is asked first (read through mayUse): when it holds the digest, the transaction is `me`, whatever the journal's `pending` or owner.json say, so repo content names a way out only to a run whose record doesn't hold it (round 16). Otherwise it is decided from the recorded uid and the recorded folder (the recorded one only while it is a folder with the recorded identity): `me` (this uid, the recorded folder the one this run uses, its record holding the digest), `lost` (this uid, but the folder at the recorded path is gone, is one mayUse refuses this uid, isn't the recorded one, or its record no longer holds the transaction), `unreadable` (this uid, mayUse letting it use the recorded folder, but that folder or one above it, the uid's own, can't be entered; round 16) or `other` (another uid, or this uid with another per-user folder whose record holds it); a staging folder is `me` only when this run's record holds its digest (round 16). Any run that isn't `me` and finds it pending, in the journal or, with the journal's `pending` lost, in a staging folder, is refused before it writes anything (the CLI's `izzy-ds apply` runs this gate before consent, and a check that only reads, such as consent's, never makes the per-user folder): `other` with the recorded folder there, one mayUse lets its uid use, gets the one way out that reaches that record whether sudo keeps HOME or resets it (round 17, row 3: one this run can't look into is never answered as reachable, since its record may be gone: the refusal says `, which uid <n> can't read`, and names that way out, then `--adopt`'s), `run <sudo | sudo -u <the name this machine has for the uid: getent passwd on Linux, id -P elsewhere> | sudo setpriv --reuid=<uid> --regid=<the recorded gid> --clear-groups (Linux, a uid with no name here) | nothing for its own uid, unless it runs under sudo from another uid> env XDG_CONFIG_HOME=<the folder above the recorded one, shell-quoted> izzy-ds apply --rollback; if izzy-ds ran in a container or on another machine, finish it there` (elsewhere, a uid with no name: `run izzy-ds apply --rollback as uid <n>, with XDG_CONFIG_HOME=<…>`); `lost`, and `other` whose recorded folder is gone or refused, get that last sentence and `if that run, container or machine is gone for good, run izzy-ds apply --rollback --adopt`; round 17, row 3: a way out names the uid that can finish it, so where root began the transaction and rule (a) lets root work in the checkout (its top folder and `.izzy-ds` root's), that --adopt, printed to another uid or to root under sudo, is `run sudo env XDG_CONFIG_HOME=<the folder above root's recorded one> izzy-ds apply --rollback --adopt` (plain `sudo` when there is none root may use), and another uid's own --adopt there is refused with it; `unreadable` gets `make it readable again (chmod u+rwx <the folder>), then run izzy-ds apply --rollback` (round 18: no `or … --adopt`, which row 9 refuses with the same chmod); round 18, a way out is built from its reader's view: another uid's recorded folder this run can't read gets that uid's own --adopt (`run <as that uid> env XDG_CONFIG_HOME=<the folder above its recorded one> izzy-ds apply --rollback --adopt`, or `… as uid <n>, with XDG_CONFIG_HOME=…`), and a run under `sudo -u <name>` prints its own --adopt as that uid, with the folder above the per-user folder it uses; a way out never names a folder mayUse refuses the uid that would run it, and no izzy-ds output prints shell steps that restore or delete files (round 16 removed round 15's steps by hand: followed, they overwrote team edits and acted through links). `izzy-ds apply --rollback --adopt` (adoptPending, round 16) is the way out for `lost`, `unreadable` and an `other` whose starter can't be reached here (a container's root on Docker Desktop, another machine), and for a staging folder no record or owner.json claims. Before any write it checks, in order: the transaction gate (a starter that can be reached is refused again with its own way out; no live run holds the repo's lock in the recorded folder where its uid may use it, round 17, row 9: a lock it can't check there, the folder or the lock's owner record unreadable, refuses, naming the folder and the uid that can read it, `make it readable again (chmod u+rwx <folder>), then run izzy-ds apply --rollback` for its own uid, `run <as that uid> env XDG_CONFIG_HOME=<…> izzy-ds apply --rollback --adopt` for another; nor in this run's), root's rule (a) with no new exception, mayUse on this run's own per-user folder, and, before a takeover, round 11's ownership pre-check. Round 17, row 5: it takes over only staging's copy of the steps that is tied to a run, izzy-ds's own (readSteps), of the journal's `pending` (its id and backups exactly the journal's), in a folder no other uid could have written (`.izzy-ds/staging`, the `<hex>` folder, its `.izzy-ds` and transaction.json each this uid's own, never a link, and not writable by its group or every uid unless sticky); no way out offers a chown that would make another folder adoptable. Round 18: for root, a folder owned by the checkout's owner counts as its own where `.izzy-ds` is that owner's (root's writes there get that owner, ownLikeFolder), so root's own rollback in the developer's checkout reads staging's results too; an owner.json counts only in a staging folder no group or other uid could write (no link, and `.izzy-ds/staging`, the `<hex>` folder, its `.izzy-ds` and owner.json not group- or world-writable unless a sticky folder), otherwise the folder is unclaimed and never blocks; before the lock, `.izzy-ds` must be writable by this run (a listing and a takeover both end the journal's `pending` there): another uid's `.izzy-ds` holding that uid's transaction gets that uid's own --adopt, never a chown, this user's own gets `(chmod u+rwx <.izzy-ds>), then run the command again`, any other round 11's pre-check; a record this run wrote as `listed` never makes another uid's transaction this run's; and a journal that doesn't parse is named under the lock as --rollback names it (git's merge-conflict markers as such: `resolve the conflict in it, then run izzy-ds apply --rollback`). Then it writes that copy into this run's own record, which takes the transaction over (round 17, row 2: the journal is the repo's truth, one pending transaction at a time, so a record of another transaction for this repo that the journal doesn't name is moved to the kept list: its staging folder marked kept where this run may write in it, never deleted or swept, and listed with what the rollback keeps), and runs --rollback's rollback under this run's lock: team edits kept and listed, no link followed (an adopted record carries no folder identities, so nothing is written or removed through a link anywhere on a path, and a folder the apply created is removed only while it is an empty folder), a missing or changed copy kept and listed, a path or the manifest the copy lists no state for kept and listed, the kept list recorded before the journal is cleared; what a non-root run restores is its own (X8). With the journal's `pending` but no copy of the steps it may take over (none, not izzy-ds's, not tied to the journal, in a folder another uid could have written), or (row 8) a journal whose backups aren't the ones its owner's record holds, under the gate (the lock, mayUse, root's rule; rows 1 and 8): nothing is restored; each copy is named with the path it belongs to (the staging folder gone: each path the journal's `pending.backups` lists, and nothing is made again), the run says izzy-ds can't tell those files from team edits, and the folder is marked kept where this run may write in it (kept.txt holds the same list); that listing is written to this run's own record first, as a rollback's kept list is, then the journal's `pending` is ended and the record dropped, so it is never swept and no longer counted as pending, and a stop in between is finished by the next --rollback, which says the same; planning after it isn't refused. A staging folder the journal doesn't name (an owner.json's whose record is lost, or one no record or owner.json claims) is listed and kept the same way, never taken over (row 5). Under the lock it reads what is pending again: a transaction another run finished meanwhile is said so, and nothing is written (row 6). No izzy-ds output names a way out by hand (row 8). "set pending to null" is never a way out, since that loses the copies; another uid's journal or owner.json this run can't read counts as that uid's transaction, its way out named with no folder; never a chown; its owner may always finish it, whether the journal, its per-user record alone or its staging folder alone holds it, and root, finishing its own, gives what it writes or restores, in the repo and in `.izzy-ds` (staging copies, `owner.json`, `kept.txt`), the owner and group of the folder that holds it; otherwise root never starts work in a repo whose top folder or `.izzy-ds` belongs to another uid, and the messages for root are used only when the process uid is 0. (c) Whether a run may use its per-user folder is decided by `mayUse` (user-dir.ts), which every writer of the folder (before it makes anything and after), every reader that vouches for a record (userStateDirIfAny, and since round 16 `recordHere` and `plansMadeHere` too) and every run gate asks: the folder that holds `izzy-ds` (P: `$XDG_CONFIG_HOME`, else `$HOME/.config`) is checked as written (lstat of each part, so a link counts as itself and its owner counts) and as it resolves (realpath, then each folder up to `/`). P, when it exists, must be the run's own both ways (no sticky exception for P itself); when P is missing, its nearest existing ancestor must be the run's own, or a sticky, world-writable folder root owns (`/tmp`), where the run makes P itself; every folder above must be the run's own or root's, both ways (a sticky folder another uid owns lets that uid rename what is in it); for root every part must be root's; no folder on the way, as written or resolved, may be one every uid can write that isn't sticky, whoever owns it, root included (round 16: any uid could rename what it holds; `<folder> can be written by any uid and isn't sticky, so another uid could swap what it holds; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid <you> owns`). Otherwise `<the folder> belongs to uid <n>; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid <you> owns`, before anything is made. Each missing folder is made one level at a time on the resolved path, mayUse asked again before each level and after the last, and the path as written must then lead to the folder that was checked (the same device and inode); a folder that appears meanwhile is never made into; after a refusal the run removes each folder it made, deepest first, while it is empty and still the one it made; a part that vanishes between the lookups is a clean refusal (`<path> changed while izzy-ds was checking the way to its per-user folder <dir>; run the command again`), never a raw error. (d) A chown way out is named only for repo state another uid owns while no other uid's transaction is pending, and for the run's own per-user folder, inside a HOME it owns, that another uid owns; never for a `.izzy-ds/staging/<hex>` folder no record of this user's claims (PR #21 review, round 18's open point: `<.izzy-ds/staging> holds a folder another uid owns that no record of yours claims (<folder>: uid <n>); izzy-ds never takes it over`, with no chown for it; a folder that holds one is chowned alone, `sudo chown <uid> <folder> && sudo chown -R <uid> …`, and such a folder by itself never blocks); planning runs the same pre-checks as `apply`; a per-user folder izzy-ds can't create is refused naming HOME and XDG_CONFIG_HOME. Ownership refusals (Task 3, rounds 10 and 11): a per-user folder or record another user owns is refused with the `sudo chown` that gives it back, and `izzy-ds apply` and `--rollback` first check, before any write, that the per-user folder and everything in it, `.izzy-ds` and everything in it, and each folder the apply created for a journaled path are the user's own, naming every one another user owns in one `sudo chown -R <uid> <path> …`; when izzy-ds itself runs as root or under sudo, each of these refusals names a way to run izzy-ds as the owner instead, under sudo (`SUDO_UID` set) `izzy-ds is running as root (under sudo?) but <path> belongs to uid <n>; run izzy-ds as that user, without sudo`, and as root without `SUDO_UID` (a container or a CI job over a checkout another uid owns) `izzy-ds is running as root but <path> belongs to uid <n>; run izzy-ds as uid <n> with HOME set (in a container: docker run --user <n>, or the job's user setting), so the files it writes stay that user's`, and never suggests chowning a user's files to root.
    - `src/lifecycle/plan/apply.ts`, which removes `.izzy-ds/staging/<hex>/` directories: the plan's own (Task 2's `stagingDir(plan.digest)`: the digest's hex part only, so no `:` on Windows), and in `sweepState` any other folder there whose name is a plan digest's 64 hex characters, never another name. Each goes through `removeStagingDir`: after `resolveInside` (passed as `.izzy-ds/staging/<hex>`, without the trailing `/`: Plan 0 refuses empty segments) and only once no folder on that path is a symlink. It also `rmdir`s an empty folder its plan created under the plan's paths when it rolls back (round 6: only one whose recorded identity it still is), the empty temp folder `mkdirSafe` made for one of those folders under the name the apply derives for it (round 7: `tempNameFor`, 16 hex of sha256 of the transaction and the path; never a pattern, so a team's `.izzy-tmp-*` entry stays), and an empty `.izzy-ds/staging` (review M-2, round 2 M-1: `rmdir` removes only an empty folder, and never one reached through a symlink). A staging folder marked kept (round 8: it holds the versions from before the apply of files a rollback after a stop kept as the team changed them) stays until the team deletes it. As root finishing a transaction it began itself, it `lchown`s each file or folder it has just written or restored to the owner of the folder that holds it, never through a link (round 12, row 1(c)). Every backup, file write, restore, folder make and file delete it does goes through `writeFileSafe` (its temp files named the same derived way, in the plan's folders and in `.izzy-ds` alike, and swept by exact name only: no pattern sweep anywhere, round 8), `mkdirSafe` and `removeFileSafe` (Task 3; rounds 5–8). After a stop, a rollback never refuses over a copy (round 12, row 2): it decides each path from its file first, and keeps a file the apply changed whose copy is gone or changed, listed with the reason; a rollback with no journal `pending` marks its per-user record before its first restore, and no apply starts a transaction over a marked record (row 3). A run removes a staging folder, or the temp files of a digest, only when its own record claims it (round 14, row 4; its plan record for the temp files of plan.json and plan.diff), whatever an `owner.json` says; any other staging folder is left in place, one no other run's `owner.json` claims named once (`<path> holds copies from an apply that no record of this user's claims; if no izzy-ds run (here, in a container or on another machine) has it pending, run izzy-ds apply --rollback --adopt`: round 16, no note invites deleting a staging folder that holds copies of a transaction not rolled back; round 17, row 5: --adopt lists it and marks it kept, so one this run may not mark, another uid's folder, is named with no way out: `… in a folder this user can't mark kept; izzy-ds never takes it over or deletes it`), never blocking; while any per-user record of this repo's holds a transaction the journal doesn't list as applied (the journal's `pending` lost, or a begin stopped before saving it), marked or not, `apply` and every planning command refuse before writing, naming only `run izzy-ds apply --rollback`, so the stale-plan refusal never comes first and planning never sweeps (round 13, row 3). The five known limits, the only exceptions to "the apply never touches team content" (round 10): (1) identical bytes (round 8): a team file holding exactly the bytes the apply wrote, at a path the apply created, is taken for the apply's own and deleted by a rollback; (2) the rename instant (round 7): an empty folder the team makes at a planned folder's name between `mkdirSafe`'s last lstat and its rename is replaced by the apply's (never one holding anything); (3) a placed folder's inode reused (round 9): on a file system with no birth time (ext4 with 128-byte inodes), a team folder that took the inode of a folder the apply placed can't be told apart from it, and a resume writes the plan's files into it; (4) edits made while a run step runs (round 9): izzy-ds can't tell them from the command's, so they count as the run step's and a rollback reverts them; (5) a re-made begin-time folder whose inode is reused (round 10): on a file system that reuses inodes (Linux), a folder that was there when the apply began, removed and made again at the same path, can take its old inode and is then taken for the original, so a resume puts the planned files in it and a rollback restores a deleted kit file there; the same holds for the per-user folder a transaction recorded (round 16, row 4): where the file system keeps no birth time (ext4 with 128-byte inodes), one removed and made again at its path that takes the old inode counts as the recorded one, but since round 16's rows 1 and 3 that can no longer lose copies: a transaction is a run's only when its own record holds the digest, so a re-made folder without it is `lost`, and --adopt finishes it; no team file is changed or removed. A later birth time can't tell (5) apart as it does (3): overlayfs gives a lower-layer folder a new birth time when a plain apply makes a folder in it, and fuse-overlayfs reports FUSE, so any file system the check missed would refuse a plain apply.
    - `src/lifecycle/home/git.ts`, for the scratch bare repo of a home fetch under `os.tmpdir()`: `mkdtemp`, then `rm` in `finally` (Task 9).
    - `src/lifecycle/trust/store.ts`, for the per-user trust file outside every repo: `chmod 0600` of the file, in the folder `ensureUserStateDir` makes (Task 17).
  - repo-relative POSIX paths. Every path Plan 3 stores (plan steps and `base`, journal edits, `created` and `deleted`, manifest keys, artifact `files`) passes Plan 0's `isRepoPath` (`src/core/safe-fs.ts`). `readPlan`, `loadJournal` and `loadManifest` reject any other path with `PlanError('invalid')`. Plan paths also fall into two classes, each defined once in Task 2's `src/lifecycle/plan/paths.ts`:
    - **Kit-authored** (`isKitAuthoredPath`): manifest file keys, kit `create` targets and staging copies. Each segment matches `^[A-Za-z0-9._\-\[\]]+$` (brackets for route params such as `[locale]` and `[slug]`), doesn't end in `.` and isn't a Windows device name (`CON`, `nul.txt`, `COM1.css`).
    - **Project edits** (`isProjectEditPath`): integrate, managed-block and other edit targets, manifest block hosts, every journal path and backup key, and the targets of project or generated deletes. Each segment refuses a trailing `.` or space, `:`, a `~<digits>` short name, control and default-ignorable characters (HFS+ drops U+200C and U+FEFF when it looks a name up, so `.g<U+200C>it` is `.git` there), a Windows device name, non-NFC text and any character whose full case fold differs from its lowercase (`ſ`, `ﬁ`, `ß`, `ẞ`). Spaces, `(`, `)`, `@` and other NFC Unicode are allowed, so `app/(marketing)/layout.tsx` and `My App.xcodeproj/project.pbxproj` work.
    - Both classes are also checked at the real path through any symlinked directory (Task 2's `assertPlanAllowed`), unless the real path is the spelled one on a folding volume (an NFD-stored folder, another letter case) with no symlink on the way.
  - exit codes `0` ok, `1` blocking findings, `2` error
  - Actions pinned to 40-hex SHAs with `persist-credentials: false`
  - no invented data, with test inputs only in `test/` and labelled
- Plans 0–2 names and types are consumed, never redefined or renamed. Plan 0's errors are constructed only as `new ConfigError(field, message)`, `new UnsafePathError(path, message?)` and `new NativeIntegrityError(path, message?)`. The required standard tokens come from Plan 0's `requiredStandardTokens(outputs)` (the required `StandardToken`s, with `size.target.<p>` only for `p` in `outputs`); Plan 3 has no list of its own.
- **Registries.** A task registers a generator or a core check by editing the array literal in `src/build/generators.ts` or `src/check/core-checks.ts`: one import line and one array entry. Importing a module never registers anything. Tests that need an extra entry push it and remove it in `afterEach`.
- **Test support.** Tests reuse Plan 2's `test/support/` (`makeRepo`, `removeRepo`, `writeRepoFile`, `fakeIO`, `stubAdapter`, `testConfig`) unchanged. Plan 2's `StubInit` can't set `detect`, `scan` or `installSteps`, so Plan 3 adds its own test helper `test/lifecycle/helpers/adapter-stub.ts` (Task 1), which wraps `stubAdapter`.
- **Package reads.** Every Plan 3 function that reads the izzy-ds package's own files (`package.json`, `templates/`, `skills/`, `dist/`, `native-dist/`) takes an optional `pkgRoot` parameter defaulting to Plan 0's `packageRoot()`, and passes it on to what it calls (`finalizePlan`, `kitVersion`, `cliCommand`). A planner takes it in `deps`, `applyPlan` in `ApplyOptions`. Tests pass a temp package root made with `makeRepo` (a `package.json` with `"name": "izzy-ds"` and a test-input `version`, plus the files the test needs). The one function that reads the repo's *installed* copy, `computeTrustSnapshot`, keeps its own default (Task 17).
- **Printed commands.** Every next-step command the CLI prints (what to run next, or how to fix a problem) names a pinned izzy-ds: `<packageDir>/node_modules/.bin/izzy-ds <cmd>` when that install is at the running version, and before it is, the neutral pinned form `npx --prefix=/ izzy-ds@<exact kitVersion()> --root <the real root> <cmd>` (Codex re-check 4 T3-10 ruling, 2026-11-27: always this form, wherever it is typed; `--prefix=/` makes npm look for a local project at `/`, so it never runs an izzy-ds install in or around the folder the command is typed in, and the shell's folder stays the command's, so the root is named). Output never contains an unversioned `npx izzy-ds`. Task 2's `cliCommand` returns the stored form (`npx izzy-ds@<v>`, no absolute path) and `printedCli` turns it into the printed one. That covers command output, plan `next` and `notes` lines, the adoption report, and hook and `doctor` messages. Task 2's `cliCommand` builds the prefix. The AGENTS.md block (Task 5) and the skill (Task 18) are fixed documentation: they write `npx izzy-ds <cmd>` as shorthand, and each says to run the form the CLI prints.
- **Dates.** Every planner takes `createdAt` in its options: the planning run's time, a full UTC ISO 8601 string, which the CLI passes as `planningTime(io)` (`io.now()`, a `CommandIO` clock beside `today()`, injectable in tests; the clock when an IO has none). `finalizePlan` stores it as `Plan.createdAt`, so two planning runs never share a digest (PR #21 review: a plan reverted, or rolled back, and planned again the same day is a new plan). `applyPlan` stamps `JournalEntry.appliedAt`, a UTC `YYYY-MM-DD` date, from `ApplyOptions.today`, and `applyCommand` passes `io.today`.
- Each command file exports `<name>Command(opts, io: CommandIO, deps?) → Promise<0 | 1 | 2>` (Plan 2 `src/cli/command-io.ts`) and `register(program)`. `register` uses Plan 2's `exitOverride` pattern, so usage errors exit 2.
- Every writing command (`init`, `adopt`, `sync`, `update`, `migrate`, `remove`) writes only `.izzy-ds/plan.json` and `.izzy-ds/plan.diff`, and changes nothing else (spec §9). There are two exceptions:
  - the read-only `adopt` scan writes only `.izzy-ds/adoption-report.md`
  - `adopt --propose` and `init --page` write only under `.izzy-ds/adoption/`

  Only `izzy-ds apply` changes project files.
- An existing file is never overwritten, with two exceptions: `update` replaces a kit-owned file whose digest still matches the manifest, and `sync` replaces the generated files it mirrors. Any other collision becomes a marked managed block, a journaled integration edit or a listed conflict (spec §9).
- Commands come only from code. A `run` step must match the allowlist in Task 3. Token, spec and home data never supply commands, hook commands, executable paths or tool arguments (spec §9.6).
- Hooks run only in trusted repos, through the project-installed, pinned `<packageDir>/node_modules/izzy-ds/dist/cli/index.js`, never `npx …@latest`. They run the edit tier only, through `runCheck(…, { readOnly: true })`: never Gradle, Xcode, build plugins or package scripts. They always exit 0 (spec §8, §9.6).
- `izzy-ds trust` records trust only when stdin is a TTY, so an agent can't re-trust a repo by itself.
- Install prompts and the README name the exact version (`npx --prefix=/ izzy-ds@0.1.0 init`, the registry-only form: npm looks for no local project, so an izzy-ds already in the checkout is never what runs), never `@latest` (spec §9).
- impeccable is installed, never copied, with `npx impeccable@<compat.tools.impeccable> install -y --providers=<list> --scope=project`. These flags were verified in impeccable 4.7.0's README. The `install --project` flag in spec §9.1 step 2 does not exist in that release, so Task 4 amends that line of the spec to the verified form.
- A home artifact is data only. Every file must be a regular blob (git mode `100644`) with one of the extensions `.json`, `.md`, `.css`, `.swift`, `.kt` or `.xml`, and no symlinks, submodules or executable bits. Consumers mirror it in Plan 0's `homeLayout` shape (spec §9.4).
- In a home or `both` repo, `DESIGN.md` and `.impeccable/design.json` are written only by `izzy-ds build`. Build keeps the DESIGN.md prose and the sidecar's `components` and `narrative`, which belong to impeccable. No lifecycle plan step may touch either file.
- In a consumer, `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` at the repo root are generated copies of the home's. They are written only by `sync`, digest-verified and never hand-edited. impeccable's detector and skill look for them at the root. When `packageDir` isn't `.`, `DESIGN.md` and `.impeccable/design.json` are copied again to `<packageDir>/` (the layout of the home's DESIGN.md mirror), where impeccable's detector finds them from the web app, under the same rules (PR #21 review, progress.md's monorepo ruling). The `.izzy-ds/home/` copies stay for Plan 0's `homeLayout`.
- Generated user-repo workflows are Plan 3's core workflow, which runs `izzy-ds check --core-only`, plus the adapters' `izzy-ds-<platform>.yml` (Plans 4–6), which run `izzy-ds check --platform <p>` (Plan 2 adds both flags). `finalizePlan` refuses any plan that creates a workflow failing these rules (spec §9.6):
  - runs on `pull_request`, never `pull_request_target`
  - `permissions: contents: read`, no secrets and no `id-token`
  - every action pinned by SHA and every container image by digest, with `persist-credentials: false`
  - `timeout-minutes` on every job
- Inside those workflows `CI` is set, so `requires: 'ci-environment'` units must run (Plan 0 `evaluate`). The hook and `doctor` run outside CI and report `evaluation.skippedLocally` as information only.
- git runs with argument arrays, never through a shell, with `-c protocol.allow=never -c protocol.https.allow=always -c protocol.file.allow=always` and `GIT_TERMINAL_PROMPT=0`. A URL or ref that starts with `-` is refused.
- **Package root.** Plan 0's `config.packageDir` (default `.`) is the directory holding `package.json`, the lockfile and `node_modules/izzy-ds`. One rule for the lifecycle commands (PR #21 review): `init`, `sync` and every later lifecycle command gate packageDir through detect's `safePackageDir` (`assertPackageDir`, or `detectPackageManager`) before they use it; the config schema and the CI workflow renderer accept more (any `isRepoPath`), and `localCli` shell-quotes a path outside `[A-Za-z0-9@+._/-]` anyway, through the one `shellWord` (`src/lifecycle/shell.ts`). Lockfile detection, every install, the `devDependencies` edit, the hook entries, the trust snapshot and `pinnedInstallProblem` all work under it. Before a config exists (`init`, `adopt --wire`) it comes from `--package-dir`, default `.`. Adapters never install `izzy-ds` themselves; Plan 3's devDependency step does.
- **Package managers.** npm, pnpm and Yarn are supported, detected by lockfile in `packageDir`: `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`. Yarn is Berry when `.yarnrc.yml` exists, else classic. The same detection drives install steps, `update`'s dependency edits and the generated CI templates, and it fills Plan 0's `InstallContext.packageManager` for every adapter's `installSteps`. A plan error is raised for:
  - no lockfile
  - more than one lockfile
  - a Bun lockfile (`bun.lock`, `bun.lockb`). Bun is out of scope for 0.1, and the README says so. The Bun message wins when another lockfile is present too.
  - Yarn Plug'n'Play: Berry needs `nodeLinker: node-modules` or `pnpm`, because the hook and trust read `<packageDir>/node_modules/izzy-ds`
  - pnpm or Yarn without an exact `packageManager` field (`<name>@<x.y.z>`), because generated CI installs that exact version through Corepack. Corepack ships with Node 24 and is dropped from Node 25 (Node docs), so generated CI pins Node 24.
- **Concurrency limit (design §9.6).** `apply`, `sync` and `build` are safe against any state of the checkout present when the command starts, and against any state a stopped or killed run left behind. A change another process or person makes to the checkout while the command runs is out of scope: no task adds a lock, retry or extra re-check for it, and a review finding that needs such a change during the run is answered with this limit, not fixed.
- **Rollback after a stop (design §9.6).** A file that holds exactly the bytes the plan writes, at a step the apply had marked as being written when it stopped, counts as the apply's own write: `izzy-ds apply --rollback` puts that file back as it was before the apply and names its path, even when a person saved those same bytes there while the apply was stopped. izzy-ds can't tell the two apart, and no order of marker and write removes the doubt (marking after the write would leave the apply's own write behind after a rollback); the bytes stay in the plan and its diff (ruling on Codex pass 5 U1-1, U2-1, U4-1).
- **Windows is supported in 0.1.** `run` steps execute through `cross-spawn` with no shell. Plans, journals, manifests and reports keep POSIX paths (Plan 0). This repo's core CI job also runs on `windows-latest`, where it runs only `npx vitest run test/core test/lifecycle test/cli`. `ubuntu-latest` runs the whole suite. The symlink tests under `test/core`, Plan 0's and any other plan's, are skipped on Windows with `it.skipIf(process.platform === 'win32')`, and so is every Plan 3 test that creates symlinks or uses POSIX file modes (Task 3).

## Review Focus

1. **`apply` interrupted at any point** (killed between a write and its journal update), then run again. People expect it to finish, with exactly one managed block per marker and one journal entry. Tests: Task 3.
2. **A file the plan touches is edited after the plan was shown** (someone tweaks AGENTS.md before approving). People expect a "plan is stale, re-run the command" refusal with nothing written. Tests: Task 3.
3. **Managed-block markers that were hand-edited, duplicated or left unbalanced, and CRLF files.** People expect a conflict naming the file, the file left untouched, and CRLF endings kept. Tests: Tasks 1 and 2.
4. **A hostile or broken home**: a symlink, an executable bit, a `.sh` or `.js` file, a `..` path, a tag that moved since pinning, or a URL or ref starting with `-`. People expect `sync` to refuse, name the file, and write nothing. Tests: Task 9.
5. **Executables or the package changed after trust** (a PR swaps the detekt JAR or bumps `izzy-ds` in the lockfile), or `trust` run by an agent without a TTY. People expect the hook to be suspended with a note on how to re-trust, and `trust` to refuse. Tests: Tasks 17 and 21.
6. **The concurrency limit (design §9.6).** A finding that holds only when another process or person changes the checkout while `apply`, `sync` or `build` runs is out of scope and is answered with that limit; a finding about a state present when the command starts, or left by a stopped or killed run, is in scope.

## Order of work

Task numbers are stable, because other plans and the runbook cite them; the lines below give the order. Every task starts only after every task it consumes from.

- **Before Task 1:** Plan 2 Task 4 must have merged, for `test/support/` and `CommandIO`.
- **Stream A, the engine:** Task 1 → 2 → 3. Task 2 creates `src/lifecycle/package.ts` (`kitVersion`, `cliCommand`) and exports `IZZY_HOOK_MARKER` and `isKitHookHandler` from `plan/ownership.ts`, so no later task is needed to type-check it. Task 3 adds the plan-time `assertRunAllowed` call to `finalizePlan`.
- **Stream B, wiring pieces:** Task 5 after Task 2. Task 7 after Task 1 and Plan 2 Tasks 1–2. Tasks 4 and 6 after Task 3: both use `PM_COMMANDS`, and Task 6 also adds the workflow gate to `finalizePlan`.
- **Stream C, home:** Task 8 after Task 2 (`kitVersion`), Plan 1 Tasks 3 and 9 and Plan 2 Task 2. Then Task 9, after Tasks 3, 7 and 8.
- **Stream D, adoption data:** Task 10 after Task 1 (its test helpers). Task 11 after Tasks 1 and 10 (`prettyJson`, `PlanError`, `ScanResult`) and Plan 1 Tasks 1, 2, 3, 6, 11 and 12.
- **Commands:** Task 12 `init`, after Tasks 3–9 and 11, Plan 1 Task 3, and Plan 2 Task 1's templates. Then Task 13 `adopt`, after Tasks 10–12 and Plan 2 Task 8. Task 15 `migrate` after Task 3. Tasks 14 `update` and 16 `remove` after Task 12, in parallel.
- **Trust and distribution:** Task 17 `trust`, after Task 2. Task 19, the plugin, after Task 5. Task 20, release and README, after Tasks 6, 12 and 17.
- **After Plan 2 merges:** Task 21, the hook (also after Task 17), Task 22 `doctor` (also after Tasks 12, 14 and 17), and Task 23, the baseline and raising levels (after Tasks 13 and 22).
- **Last:** Task 18, the skill, after Tasks 13–17, 22 and 23 and after Plans 1–2 have merged. Its test resolves every command and flag the skill names: `update` (Task 14), `migrate` (Task 15), `doctor` (Task 22), `adopt --baseline` (Task 23), and `build`, `check` and `attest` (Plans 1–2). Until then Task 5's placeholder `SKILL.md` stands in.
- **What other plans import from this one:** Plans 4, 5 and 6 import `ciInstallSteps` from `src/lifecycle/ci/workflow.ts` once **Task 6** has merged, and `PM_COMMANDS` from `src/lifecycle/plan/run.ts` once Task 3 has merged. Their trust resolvers go into Plan 0's `trustExecutables`, not into this plan.
- **Shared files** get one line per task, so expect trivial rebases:
  - `src/cli/program.ts`: one `register` line per command task
  - `src/build/generators.ts`: Tasks 7 and 8
  - `src/check/core-checks.ts`: Tasks 8 and 17
  - `src/lifecycle/plan/finalize.ts`: created by Task 2; Task 3 adds the run allowlist call, Task 6 the workflow gate
  - `src/lifecycle/plan/apply.ts`: created by Task 3; Task 16 adds finishing a `remove`
  - `src/lifecycle/adopt/levels.ts` and `src/cli/commands/adopt.ts`: created by Task 13; Task 23 adds the baseline and the raise gate
  - `test/repo/hygiene.test.ts`: one `WRITE_ALLOWLIST` line each from Tasks 3, 9 and 17
  - `package.json`: Tasks 1, 3, 11 and 14
  - `.github/workflows/ci.yml`: Tasks 3 (Windows matrix) and 19 (plugin job)
  - `.github/workflows/release.yml`: created by Task 20. Plans 5 and 6 each add one `native-<platform>` job and its id in `publish.needs`, nothing else.

---

### Task 1: Plan model, managed blocks and the readable diff

**Files:**
- Create: `src/lifecycle/json.ts`, `src/lifecycle/plan/types.ts`, `src/lifecycle/plan/blocks.ts`, `src/lifecycle/plan/platform-patch.ts`, `src/lifecycle/plan/diff.ts`, `src/lifecycle/plan/plan-file.ts`
- Create: `test/lifecycle/helpers/tree.ts`, a test helper: `readTree(root): Promise<Record<string, string>>`, every file's text keyed by repo path
- Create: `test/lifecycle/helpers/adapter-stub.ts`, the test helper below. Tasks 4, 10, 12, 14, 16 and 22 use it, so it lands here, before any of them.
- Modify: `package.json` (dependency `diff` 9.0.0)
- Test: `test/lifecycle/blocks.test.ts`, `test/lifecycle/plan-file.test.ts`, `test/lifecycle/helpers.test.ts`

**Interfaces:**
- Consumes: `PlanStep`, `Owner`, `Platform`, `PackageManager`, `InstallContext`, `ScanSection` (Plan 0 `seams.ts`, `types.ts`); `writeFileSafe`, `readTextSafe`, `sha256`, `isRepoPath` (Plan 0 `safe-fs.ts`); `testConfig`, `stubAdapter`, `StubInit`, `StubAdapter` (Plan 2 `test/support/`, tests only).
- Produces:

```ts
// json.ts
export function prettyJson(value: unknown): string;   // keys sorted by code point recursively, 2-space indent, trailing '\n'
                                                       // (Plan 2's canonicalJson is the compact form; this is the indented one)

// plan/types.ts
export type LifecycleCommand = 'init' | 'adopt' | 'sync' | 'update' | 'migrate' | 'remove';
export type AgentId = 'claude-code' | 'codex' | 'cursor';
export type Reversal =
  | { kind: 'json-unset'; pointer: string[]; value: unknown }   // remove the key at pointer if it still deep-equals value
  | { kind: 'json-hook-strip'; marker: string; created?: string[][] };
      // remove the hook handlers Task 2's isKitHookHandler matches (applied by Task 16). created: the JSON pointers of the containers
      // the merge added (['hooks'], ['hooks', '<event>']); the strip removes a container it empties only when listed there, so a
      // team's own empty `hooks` or event list stays byte for byte. Absent (an older journal): every emptied container goes
export type ApplyStep =
  | (PlanStep & { reverse?: Reversal })                       // every Plan 0 kind, set-platform-config included; 'integrate' with before '' = "file absent";
                                                              // a kit create's Plan 0 `source` is recorded in the manifest.
                                                              // set-platform-config is defensive: Task 12 folds adapters' patches into the
                                                              // created config and Task 14 drops them, so no Plan 3 command leaves one in
                                                              // plan.json, but the diff, finalisation and apply still handle it
  | { kind: 'delete'; path: string; digest: string; description: string };  // digest = expected current content
export interface Conflict { path: string; reason: string }
export interface HookListing {
  agent: AgentId; owner: 'izzy-ds' | 'impeccable'; file: string;
  event: string; matcher: string | null; command: string; timeout: number;
}
export interface Plan {
  version: 1; command: LifecycleCommand; phase: string; kitVersion: string; createdAt: string;
  packageManager: PackageManager | null;   // Plan 0's type, detected at plan time (Task 4); run steps are checked against it
  packageDir: string;                      // config.packageDir, or --package-dir before a config exists; default '.'
  steps: ApplyStep[]; conflicts: Conflict[]; hooks: HookListing[];
  notes: string[];                         // shown with the diff
  next: string[];                          // printed after a successful apply
  base: Record<string, string | null>;     // path → sha256 at plan time; null = absent
  digest: string;                          // sha256 of prettyJson(plan without digest)
}
export type PlanDraft = Pick<Plan, 'command' | 'phase' | 'createdAt'> & Partial<Pick<Plan, 'packageManager' | 'packageDir' | 'steps' | 'conflicts' | 'hooks' | 'notes' | 'next'>>;
  // & { kitBlocks?; skip?: (step, decided: { steps; conflicts }) => boolean }: `skip` leaves out a kept step once every draft
  // step is decided (the wire's re-run installs), before the run allowlist, the ownership checks, `base` and the digest (PR #21 review)
  // createdAt: the planner's `createdAt` option (the planning run's full UTC ISO 8601 time, planningTime(io)), so no two planning runs share a digest
export class PlanError extends Error {
  readonly code: 'missing' | 'invalid' | 'tampered' | 'stale' | 'pending' | 'user-dir' | 'conflicts' | 'run' | 'locked' | 'ownership';   // 'user-dir': Task 2's ensureUserStateDir; 'conflicts', 'run', 'locked', 'ownership': Task 3's applyPlan
  constructor(code: PlanError['code'], message: string);
}
export const PLAN_PATH = '.izzy-ds/plan.json';
export const PLAN_DIFF_PATH = '.izzy-ds/plan.diff';

// plan/blocks.ts
export interface CommentStyle { open: string; close: string }
export function commentStyleFor(path: string): CommentStyle | null;
export class BlockError extends Error { readonly path: string; constructor(path: string, message: string) }
export interface FoundBlock { start: number; end: number; content: string }   // content between marker lines, LF-normalised
export function findBlock(text: string, path: string, marker: string): FoundBlock | null;  // throws BlockError
export function upsertBlock(text: string, path: string, marker: string, block: string): string;  // block '' removes it
export function blockDigest(content: string): string;   // sha256 of the LF-normalised content

// plan/platform-patch.ts
export class PlatformPatchError extends Error { readonly platform: Platform; constructor(platform: Platform, message: string) }
export function mergePlatformPatch(configText: string, platform: Platform, patch: Extract<PlanStep, { kind: 'set-platform-config' }>['patch']): string;
  // replaces each patched key of platforms.<platform> (keys left out keep their value); throws when that platform isn't configured;
  // output is JSON.stringify(x, null, 2) + '\n'

// plan/plan-file.ts
export function planDigest(plan: Omit<Plan, 'digest'>): string;
export async function writePlan(root: string, plan: Plan): Promise<void>;   // writes plan.json and plan.diff, each under the temp name paths.ts's tempNameFor derives from plan.digest (Task 3, round 8)
export async function readPlan(root: string): Promise<Plan>;               // throws PlanError

// plan/diff.ts
export async function renderPlanDiff(root: string, plan: Plan): Promise<string>;

// test/lifecycle/helpers/adapter-stub.ts (test-only; every value in it is a labelled test input)
export interface LifecycleStubInit extends StubInit {
  detect?: boolean;                                              // default false
  scan?: Partial<Omit<ScanSection, 'platform'>>;                 // default { markdown: '', values: [], unsupported: [] }
  installSteps?: (ctx: InstallContext) => PlanStep[] | Error;    // default () => []; a returned Error is thrown
}
export function lifecycleStub(platform: Platform, init?: LifecycleStubInit): StubAdapter;
  // Plan 2's stubAdapter(platform, init) with detect, scan and installSteps replaced; each of the three
  // calls is pushed to `calls` as { method }, like the stub's own methods
```

- Marker lines are `<open>izzy-ds:begin <marker><close>` and `<open>izzy-ds:end <marker><close>`, and markers match `^[a-z][a-z0-9-]*$`. Comment styles:
  - `.md`: `<!-- ` and ` -->`
  - `.yml`, `.yaml`, `.toml`, `.gitignore`, `CODEOWNERS` and `.properties`: `# `
  - `.swift`, `.kt`, `.kts` and `.gradle`: `// `
  - `.json` and everything else: `null`, and `upsertBlock` throws `BlockError`.

- [ ] **Step 1: Write the failing tests**

`blocks.test.ts`:
- `commentStyleFor` returns each style above for `AGENTS.md`, `.gitignore`, `.github/CODEOWNERS`, `.swiftlint.yml`, `detekt.yml`, `build.gradle.kts` and `Button.swift`. It returns `null` for `.codex/hooks.json`.
- `upsertBlock('', 'AGENTS.md', 'izzy-ds', 'x')` returns exactly `'<!-- izzy-ds:begin izzy-ds -->\nx\n<!-- izzy-ds:end izzy-ds -->\n'`.
- Upserting into `'# Team\n\nOwn text\n'` keeps the original text byte for byte, with exactly one blank line before the block.
- Upserting a new block replaces only the lines between the markers.
- Upserting the same block twice gives an identical string.
- Upserting `''` returns the text without the block and without the blank line the insert added.
- A CRLF file keeps `\r\n` on every inserted line and gains no lone `\n` (Review Focus 3).
- Each of these throws a `BlockError` whose `.path` is `'AGENTS.md'`: two begin markers, a begin with no end, an end before the begin, a block containing its own end-marker line, and the marker `Bad Marker`.

`plan-file.test.ts`:
- `mergePlatformPatch` on a `testConfig()` text with `web` configured, given `{ translations: ['src/i18n/*.json'], options: { tailwind: false } }`, changes only those two keys of `platforms.web`. A patch for `ios`, which isn't configured, throws `PlatformPatchError`.
- `prettyJson({ b: 1, a: { d: 2, c: 3 } })` equals `'{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n'`.
- `planDigest` is equal for two plans whose keys are in a different order.
- A plan round-trips deep-equal through `writePlan` then `readPlan`.
- `readPlan` throws:
  - code `'missing'` when there is no file
  - `'invalid'` on bad JSON, an unknown step `kind`, or a step `path` that fails `isRepoPath` (`../x`, `/abs/x`, `a\\b`)
  - `'tampered'` after one step's `contents` is edited in `plan.json`
- `renderPlanDiff` shows:
  - `--- /dev/null` and `+++ b/<path>` for a `create` on an absent path
  - `-` and `+` lines for an `integrate`
  - `--- a/<path>` and `+++ /dev/null` for a `delete`
  - `$ npm install` for a `run`
  - the host file's full before and after for a `managed-block`
  - the before and after of `.izzy-ds/config.json` for a `set-platform-config` (Plan 0's step kind), computed with `mergePlatformPatch`
  - a `## Hooks this plan installs` section listing every `HookListing.command` verbatim
  - a `## Conflicts (not applied)` section of `path: reason` lines

`helpers.test.ts`:
- `lifecycleStub('web', { detect: true, scan: { unsupported: ['styled-components'] }, installSteps: () => new Error('x') })`: `detect` resolves `true`, `scan` resolves a section with `platform: 'web'` and that `unsupported`, `installSteps` rejects with `x`, and `calls` lists the three methods in call order.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/blocks.test.ts test/lifecycle/plan-file.test.ts test/lifecycle/helpers.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement**

- `renderPlanDiff` uses jsdiff's `createTwoFilesPatch(oldName, newName, oldStr, newStr)`, with names `a/<path>` and `b/<path>`, and `/dev/null` for an absent side. The signature was checked in Context7 `/kpdecker/jsdiff`. For a `managed-block` it passes jsdiff's `context` option set to at least the host file's line count, so the whole file shows before and after.
- `readPlan` validates with a zod `strictObject` schema, then recomputes `planDigest`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/blocks.test.ts test/lifecycle/plan-file.test.ts test/lifecycle/helpers.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/json.ts src/lifecycle/plan test/lifecycle package.json package-lock.json
git commit -m "feat(lifecycle): add plan model, managed blocks and plan diff"
```

### Task 2: Ownership classes, kit manifest, journal and plan finalisation

**Files:**
- Create: `src/lifecycle/package.ts`, `src/lifecycle/user-dir.ts`, `src/lifecycle/plan/paths.ts`, `src/lifecycle/plan/manifest.ts`, `src/lifecycle/plan/journal.ts`, `src/lifecycle/plan/ownership.ts`, `src/lifecycle/plan/finalize.ts`
- Test: `test/lifecycle/package.test.ts`, `test/lifecycle/user-dir.test.ts`, `test/lifecycle/ownership.test.ts`, `test/lifecycle/finalize.test.ts`

**Interfaces:**
- Consumes: Task 1; `loadConfig` (Plan 0 Task 4); `loadRegistry` (Plan 0 Task 7); `packageRoot` (Plan 0 `src/core/package-root.ts`); `isRepoPath` (Plan 0 `safe-fs.ts`).
- Produces. `package.ts` and the hook-entry matcher live here, not in Tasks 3 and 5, because `finalizePlan` and the ownership rules need them:

```ts
// package.ts
export function kitVersion(pkgRoot?: string): string;   // the version in <pkgRoot>/package.json; pkgRoot default: Plan 0's packageRoot()
export function localCli(packageDir: string): string;   // '<packageDir>/node_modules/.bin/izzy-ds'; './node_modules/.bin/izzy-ds' for '.'
export async function cliCommand(root: string, packageDir: string, pkgRoot?: string): Promise<string>;
  // localCli(packageDir) when <root>/<packageDir>/node_modules/izzy-ds/package.json exists and its version is kitVersion(pkgRoot);
  // otherwise `npx izzy-ds@${kitVersion(pkgRoot)}`. Every printed command line is `${await cliCommand(…)} <cmd> …` (Global Constraints)

// manifest.ts
export const MANIFEST_PATH = '.izzy-ds/manifest.json';
export interface KitManifest {
  version: 1; kit: string;                                            // izzy-ds version that last applied
  files: Record<string, { digest: string; source: string | null }>;   // kit-managed files; source = the create step's Plan 0 `source`
                                                                      // (package-relative origin), null when the step had none
  blocks: Record<string, string>;                                     // blockKey → blockDigest
}
export function blockKey(path: string, marker: string): string;      // '<path>#<marker>'
export async function loadManifest(root: string): Promise<KitManifest>;   // absent → { version: 1, kit: '', files: {}, blocks: {} }
export async function saveManifest(root: string, m: KitManifest, temp?: string): Promise<void>; // temp (Task 3, round 8): the temp name the apply derives (tempNameFor), swept by that name

// journal.ts
export const JOURNAL_PATH = '.izzy-ds/journal.json';
export interface JournalEdit { path: string; before: string; after: string; description: string; reverse?: Reversal }
export interface JournalEntry {
  id: string;                         // the plan digest
  command: LifecycleCommand; phase: string; appliedAt: string; kitVersion: string;
  edits: JournalEdit[]; runs: string[][];
  created: { path: string; digest: string }[]; deleted: { path: string; digest: string }[];
  left: Record<string, string | null>; // each plan.base path's sha256 after the apply, or null (PR #21 review)
}
export interface PendingTransaction { id: string; startedAt: string; done: number[]; backups: Record<string, string | null>; rollingBack?: true }
  // rollingBack (Task 3, round 3, row 4): set durably before a rollback's first restore; a later apply finishes the rollback
export interface Journal { version: 1; entries: JournalEntry[]; pending: PendingTransaction | null }
export async function loadJournal(root: string): Promise<Journal>;   // absent → { version: 1, entries: [], pending: null }
export async function saveJournal(root: string, j: Journal, temp?: string): Promise<void>;   // temp (Task 3, round 8): as saveManifest's
// ids, created and deleted digests are sha256:<64 hex>; a backup key is never a state path; a backup value is null or backupPath(pending.id, key)
export function stagingDir(planId: string): string;               // '.izzy-ds/staging/<hex>': the plan digest's hex part only, no ':' (Windows)
export function backupPath(planId: string, path: string): string;  // '<stagingDir(planId)>/<path>'

// user-dir.ts (src/lifecycle/)
export function userStateDir(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
  // $XDG_CONFIG_HOME/izzy-ds when absolute (every OS), else %APPDATA%\izzy-ds on Windows, else $HOME/.config/izzy-ds; throws when none is usable
export function pendingRecordPath(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
  // <userStateDir>/pending.json: Task 3's per-user record of pending transactions, beside Task 17's trust.json
export function planRecordPath(realRoot: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
  // <userStateDir>/plans-<sha256 hex of realRoot>.json: one record per repo (round 9, M-4) of the plans this user's planning
  // runs wrote, { version: 1, root: realRoot, digests: [...the last 20] }
export async function ensureUserStateDir(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, uid?: number): Promise<string>;
  // the per-user folder, ready for a record: created with mode 0700 when missing (parents with the default mode), chmod 0700
  // when the user owns it with a wider mode, PlanError('user-dir') when another user owns it (stat.uid !== process.getuid():
  // the `sudo chown -R <uid> <dir>` that gives it back; when the process is root or SUDO_UID is set, the way to run izzy-ds
  // as that user instead: without sudo, or, for root without SUDO_UID, as that uid, Task 3 round 11),
  // it isn't a folder, or it is a symlink (lstat; round 9, M-8: never chmod a link's target). On Windows the mode and owner
  // checks are skipped (the per-user %APPDATA% ACL applies). The one helper for Task 2's plan record, Task 3's pending
  // record and Task 17's trust file
export async function checkUserStateFile(file: string, platform?: NodeJS.Platform, uid?: number, env?: NodeJS.ProcessEnv): Promise<'absent' | 'ok'>;
  // a record file is trusted only as a regular file (lstat: not a symlink or folder), owned by the user, mode & 0o022 === 0;
  // otherwise PlanError('user-dir', '<path> is <reason>; delete it and re-run') (round 9, M-1); one another user owns names the
  // chown that gives it back, or, under sudo (root, or env's SUDO_UID), `run izzy-ds as that user, without sudo` (Task 3
  // rounds 10 and 11). Windows: file type only
export async function withUserStateLock<T>(dir: string, name: string, fn: (lockDir: string) => Promise<T>): Promise<T>;
  // holds <dir>/<name>.lock around fn(lockDir) (round 9, M-4; Task 3 round 2, M-5: the same primitive as withApplyLock).
  // A live holder is waited for up to 10 s, then PlanError('locked') naming the lock to delete if no izzy-ds run is going;
  // a lock is stale only when its owner's pid is gone, never by age. fn gets the lock folder, where the caller stages its
  // record (writeUserStateFile's `stage`) before it is renamed into place. recordPlan and Task 3's pending record re-read
  // and write their record inside it
export async function writeUserStateFile(name: string, text: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, stage?: string): Promise<void>;
  // (added by Task 3) writes the record file `name` (a plain file name) into ensureUserStateDir(env) with writeFileSafe, then
  // chmod 0600 once lstat finds a regular file there, so a record is never group-writable under umask 002 (Windows: no chmod).
  // With `stage` (the lock folder withUserStateLock passed to fn), it is written there and renamed into place, so a killed
  // run leaves nothing in the state folder; `stage` must be a direct child of the state folder named <name>.lock or
  // <name>.lock.tmp-*, or it throws PlanError('user-dir') (round 3, row 9). recordPlan and Task 3's pending record write
  // through it
export function applyLockPath(realRoot: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;
  // (added by Task 3, review I-4) <userStateDir>/apply-<sha256 hex of realRoot>.lock
export async function withApplyLock<T>(realRoot: string, env: NodeJS.ProcessEnv, fn: () => Promise<T>): Promise<T>;
  // One apply or rollback per repo at a time, refused at once (PlanError('locked')) while another process holds it. The
  // lock primitive (holdLock, shared with the record locks):
  // - Made in one step with its owner: a uniquely named <lock>.tmp-<pid>-<host tag>-<hex> folder beside it gets owner.json
  //   { pid, startedAt, host } (0600), then is renamed to the lock's name. Released the same way in reverse: renamed to
  //   <lock>.tmp-<pid>-<hex>-released (a random name, checked with lstat first, round 3 row 8) before its owner record and
  //   folder are deleted. So the lock's name either doesn't exist or holds an owner record.
  // - Read with an identity check (lstat before and after the owner read: dev, inode, ctime), never a timer, and read before
  //   every rename into place (a POSIX rename replaces an empty folder). A folder there with no owner record was planted or
  //   is corrupt: PlanError('user-dir', '<lock> has no owner record; if no izzy-ds apply is running, delete it and
  //   re-run'), never taken over. A symlink or file at the lock path is PlanError('user-dir', '<path> is <reason>; delete
  //   it and re-run'); a symlink at a temp name is unlinked itself, never followed (round 2, M-2).
  // - Stale only when its pid is gone (process.kill(pid, 0) gives ESRCH, same host), never by age, so a long npm install
  //   keeps it. A held lock's message ends "if no izzy-ds apply is running, delete <lock> and re-run" (round 2, M-3).
  // - A dead holder's lock is taken over one taker at a time (round 3, row 7): under <lock>.takeover, made the same way, the
  //   lock is read again (owner and identity) and moved away only while it is still the one judged dead. The takeover lock
  //   itself is never taken over: a dead owner there is PlanError('locked', '<lock>.takeover was left by a stopped run; if
  //   no izzy-ds apply is running, delete it and re-run'); only a crash inside the takeover window leaves one.
  // - Leftover <lock>.tmp-* folders are swept when the lock is taken: one whose recorded pid is dead (its owner.json, else
  //   the pid its name carries), or with neither and older than 10 minutes.
export async function assertNotApplying(realRoot: string, env?: NodeJS.ProcessEnv): Promise<void>;
  // PlanError('locked') while a live apply holds the lock; finalizePlan calls it (reads only)

// plan/consent.ts (round 8, R7-4): plan.json is repo content, so authorship and consent are recorded per user
export async function recordPlan(root: string, plan: Plan, env?: NodeJS.ProcessEnv): Promise<void>;
  // every planning run (Tasks 9, 12-16) calls it right before writePlan (Task 3, round 8b: a run stopped part way through
  // writing plan.json or plan.diff then leaves a temp name derived from a recorded digest, which Task 3's sweep removes):
  // plan.digest joins the repo's record (the last 20),
  // re-read and written under withUserStateLock with writeFileSafe (a temp file and a rename) into ensureUserStateDir()'s
  // folder, so concurrent runs lose nothing
export async function plansMadeHere(root: string, env?: NodeJS.ProcessEnv): Promise<string[]>;
  // (added by Task 3, round 8b) the digests recordPlan recorded for root, read only; [] when the per-user folder or the
  // record isn't the user's own. Task 3's sweep removes the temp names derived from each, by exact name
export async function assertPlanMadeHere(root: string, plan: Plan, env?: NodeJS.ProcessEnv): Promise<void>;
  // PlanError('tampered', 'plan.json was not made by izzy-ds on this machine; re-run the command') unless recordPlan recorded
  // plan.digest for this repo: a planted (committed) plan.json, or one edited with its digest recomputed, is refused
export function assertConfirmedPlan(plan: Plan, confirmedDigest: string): void;
  // PlanError('tampered', 'plan.json changed after it was confirmed; re-run the command'): a plan swapped after the prompt
export async function applyConfirmation(root: string, plan: Plan, opts: { isTTY: boolean; yes: boolean }, env?: NodeJS.ProcessEnv): Promise<Confirmation>;
  // assertPlanMadeHere first (round 9, M-5: a forged plan's `expect` is never trusted), then planConfirmation with the mark
  // re-derived from the disk: an init/adopt/sync/update managed block on a REGENERATED_KIT_BLOCKS pair that exists on disk
  // and doesn't hold the step's `expect` text (or has none) needs consent

// ownership.ts
export type PathClass = Owner | 'state' | 'build-only';
export interface Ownership {
  classify(path: string, manifestKey?: string): PathClass;   // manifestKey: the spelled path a manifest entry is matched by
                                                             // while a step's real path is classed (default: path)
  readonly role: Config['role'];   // 'both' when there is no config
  readonly packageDir: string;     // config.packageDir; '.' when there is no config
}
export async function loadOwnership(root: string, configText?: string, agentLinks?: AgentLinks): Promise<Ownership>;
  // configText: the virtual config, when the plan creates or changes it; agentLinks: readAgentLinks(root), read here when not given
export type AgentLinks = readonly { readonly path: string; readonly real: string }[];
export async function readAgentLinks(root: string, budget?: { links?: number; entries?: number; packageDir?: string }): Promise<AgentLinks>;
  // every watched folder or file on disk (isWatchedPath: agent configuration by name at any depth, AGENTS.md anywhere, and the
  // protected roots such as .github, .vscode, Jenkinsfile and docs/CODEOWNERS; not under .git or node_modules) and every symlink
  // inside a watched folder, with the repo path its realpath resolves to ('' for the root). A path that is one of those real
  // paths, or lies under one (folded segments), is that watched path too: with .claude -> tools/claude,
  // tools/claude/settings.json is the hook host. Links leaving the repo, dangling or looping, and folders the user can't read
  // are skipped. Below a watched path every link is followed, into .git and node_modules too (steps there are still state;
  // this is discovery), and each real folder's links are listed once and reused under every alias that reaches it (unless a
  // loop cut that walk short). Past budget.links links (10,000) or budget.entries directory entries read below watched
  // paths (200,000): PlanError('invalid', 'too many agent-config links (> …); remove the symlink loops under <dir>'). Read
  // once per finalizePlan / assertPlanAllowed call
export class OwnershipError extends Error {
  readonly path: string; readonly command: LifecycleCommand; readonly rule: string;
  constructor(path: string, command: LifecycleCommand, rule: string, message: string);
}
export function assertAllowed(command: LifecycleCommand, step: ApplyStep, own: Ownership, journal: Journal): void;
export async function assertPlanAllowed(root: string, command: LifecycleCommand, steps: readonly ApplyStep[], journal: Journal, agentLinks?: AgentLinks): Promise<void>;
  // assertAllowed for each step in order, each classified with the config the steps before it leave (the disk's config first).
  // agentLinks: finalizePlan passes the ones it read; read here when not given.
  // A remove delete of a hook host is checked against the content it deletes: the disk's, or what an earlier step leaves.
  // finalizePlan checks its kept steps with it, and applyPlan (Task 3) calls it too, so the two never drift
  // A kit-owned create (owner 'kit') or a delete of a path that classifies `kit` whose path fails kitPathTrusted is refused
  // with rule 'kit-through-link' (Task 3 review I-1): applyPlan's check right before each write then refuses a link made
  // after planning (`.izzy-ds/android -> ../.github/workflows`), which finalizePlan's M-3 conflict could not see
export function applyReversal(text: string, r: Reversal): string | null;
  // a journal edit's reversal applied to text as a surgical text edit: only the removed member or array element goes, with the
  // comma and whitespace between it and its neighbour (the only one left takes the space inside its brackets: {}), and every
  // other byte stays (indent, line endings, number spellings such as 1.0 and 1e3, member order). null when it no longer applies,
  // for a text that isn't JSON as written, has a duplicate key or nests too deep, and when the cut text doesn't parse to the
  // document the reversal means. json-hook-strip requires marker === IZZY_HOOK_MARKER; with `created`, it removes only the emptied
  // containers listed there, and a container it keeps gets its own inside back (a sole child is cut with only the space before
  // it). Task 16 imports it to plan reversals
export const CONSUMER_ROOT_COPIES: readonly string[];   // ['PRODUCT.md', 'DESIGN.md', '.impeccable/design.json']
export const KIT_CREATE_GLOBS: readonly string[];
  // every path a plan task creates as a kit file, each commented with its task: the skill copies (Task 5), .github/workflows/
  // izzy-ds.yml (Task 6), .izzy-ds/templates/specs/{component,pattern}.md (Task 12), Plan 4's runner files .izzy-ds/web/
  // {playwright.config.mjs,rendered.spec.mjs} (Task 12) and its {packageDir}/ editor configs, Storybook decorator and states
  // route files plus izzy-ds-web.yml (Task 15), Plan 5's .izzy-ds/ios/IzzyDSTestKit/**, tools/Package.swift, swiftlint.yml and
  // izzy-ds-ios.yml (Task 10), Plan 6's .izzy-ds/android/** and izzy-ds-android.yml (Task 11). `{packageDir}/` is
  // config.packageDir. Exact case, brackets literal. Tasks 19 and 20 ship files in the izzy-ds package, not into a repo
export const PROTECTED_KIT_BLOCKS: readonly { path: string; marker: string }[];
  // the kit's own blocks on protected files: .github/CODEOWNERS, CODEOWNERS and docs/CODEOWNERS with 'izzy-ds' (Task 7's
  // CODEOWNERS_MARKER), AGENTS.md with 'izzy-ds' (Task 5's AGENTS_MARKER), CLAUDE.md with 'izzy-ds-agents' (Task 5's
  // CLAUDE_IMPORT_MARKER), root, exact case. Tasks 5 and 7 test that their markers match
export function protectedKindVia(p: string, links: AgentLinks): ProtectedKind | null;   // protectedKind by name or through a link
export const isProtectedKitBlock: (p: string, marker: string) => boolean;   // one of PROTECTED_KIT_BLOCKS (finalize.ts reuses it)
export const REGENERATED_KIT_BLOCKS: readonly { path: string; marker: string }[];
  // PROTECTED_KIT_BLOCKS plus Task 4's .gitignore block ('izzy-ds-state') and Task 12's PRODUCT.md product facts
  // ('izzy-ds-product'): the blocks whose text a planner regenerates into kitBlocks (round 8, R7-8)
export const isRegeneratedKitBlock: (p: string, marker: string) => boolean;
export async function kitPathTrusted(root: string, p: string): Promise<boolean>;
  // no directory on p's path is a symlink, except a documented agent-folder link (.claude, .agents, .cursor) as its first
  // segment: only then is p kit by its spelled name, so a manifest key spelled through a link counts (round 8, R7-1)
export function isStrictSubtraction(before: string, after: string, path?: string): boolean;   // lines only with a path that isLineKind
  // going from after back to before only removes content. Both JSON: every member of before is in after as written there, in the
  // same relative order at every depth (array elements as an ordered subsequence), numbers by their source lexeme. Neither read
  // as JSON even by a lenient reader (lenientJsonText) and neither JSON-like by shape (path ends in .json, .jsonc or .json5, or
  // the text opens with '{' after a BOM, Unicode whitespace and comments; '[' isn't, so TOML still compares by lines): lines as
  // an ordered subsequence. A JSON-like side that isn't JSON as written, only one side JSON (whatever the file's name), a
  // duplicate key on either side, or
  // nesting past 256 levels never is; an empty before always is. Task 16 plans an exact inverse only then
export function isIzzyOnlyHookHost(path: string, text: string): boolean;
  // path is a HOOK_HOSTS file (letter case ignored) and the json-hook-strip of text leaves {}: finalizePlan keeps a remove delete of it
export const JOURNAL_ADDS_CONTENT = 'journal edit would add content; remove it by hand';   // Task 16's conflict reason

// json.ts (Task 1's file)
export type JsonNode =
  | { kind: 'object'; members: [string, JsonNode][] } | { kind: 'array'; items: JsonNode[] }
  | { kind: 'number'; lexeme: string } | { kind: 'string'; value: string } | { kind: 'literal'; value: boolean | null };
export function readJsonSource(text: string): { ok: true; tree: JsonNode } | { ok: false; reason: 'not-json' | 'duplicate-key' | 'too-deep' };
  // text as written: members in source order, numbers as their lexeme (what JSON.parse's reviver context.source gives).
  // JSON.parse validates first; the scan then refuses a repeated key in any object and nesting past 256 levels (every value is
  // a level, the top one included)
export type JsonSpan = { start: number; end: number } & ( /* JsonNode's kinds; object members are { key, start, value } */ );
export function readJsonSpans(text: string): { ok: true; tree: JsonSpan } | { ok: false; reason: 'not-json' | 'duplicate-key' | 'too-deep' };
  // the same scan with each value's offsets (a member starts at its key): applyReversal cuts the text at them
export function sameJsonNode(a: JsonNode, b: JsonNode): boolean;   // the same document as written: member order, number lexemes
export function lenientJsonText(text: string): string;
  // text without a leading U+FEFF, and without comments and trailing commas outside strings: what npm, TypeScript, VS Code and the
  // Gemini CLI read. Only used to ask whether a reader would see JSON

// paths.ts
// The two path classes (ruling 1a). A path that fails its class is refused with rule 'repo-path', and readPlan,
// loadJournal and loadManifest reject it with PlanError('invalid'). Real-path classification applies to both.
export function isKitAuthoredPath(p: string): boolean;
  // Kit-authored: manifest file keys, kit `create` targets, staging copies. isRepoPath, and each segment matches
  // ^[A-Za-z0-9._\-\[\]]+$ (brackets for route params such as Astro's [locale], Next's [slug]), doesn't end in '.' and isn't
  // a Windows device name: con, prn, aux, nul, conin$, conout$, com0-9 and lpt0-9 (and ¹²³), with any extension, letter case
  // ignored, after trailing dots and spaces and the spaces before the extension are dropped
export function isProjectEditPath(p: string): boolean;
  // Project paths the kit edits: integrate, managed-block and other step targets (every step path passes it), manifest
  // block hosts, every journal path and backup key, and the targets of project or generated deletes. isRepoPath, and no
  // segment ends in '.' or ' ', holds ':', a '~<digits>' short name, a control character or a \p{Default_Ignorable_Code_Point}
  // character (HFS+ ignores U+200C, U+FEFF and the like), is a Windows device name, is outside NFC, or has a character whose
  // full case fold differs from its lowercase (fold(seg) !== seg.normalize('NFC').toLowerCase()).
  // Spaces, '(', ')', '@' and other NFC Unicode are allowed: app/(marketing)/layout.tsx, @modal, My App.xcodeproj
export function directoryInTheWay(p: string): PlanError;
  // PlanError('invalid', '<p> is a directory, not a file; fix or delete <p>, then plan again'): loadJournal, loadManifest and the
  // tokens-dist/registry.json reads throw it instead of a bare EISDIR
export function fileInTheWay(dir: string): PlanError;
  // PlanError('invalid', '<dir> is a file, not a directory; fix or delete <dir>, then plan again'): loadJournal and loadManifest
  // throw fileInTheWay('.izzy-ds') instead of a bare ENOTDIR
export const fold: (s: string) => string;
  // s.normalize('NFC'), every \p{Default_Ignorable_Code_Point} dropped (HFS+ ignores U+200C-200F, U+202A-202E, U+206A-206F
  // and U+FEFF in a name lookup), then .toLowerCase().toUpperCase().toLowerCase(): full case folding
export function isAgentConfigName(segment: string): boolean;   // the folded segment is .claude, .codex, .cursor, .gemini, .agents or .mcp.json
export function isAgentConfigPath(p: string): boolean;
  // agent configuration: under **/.claude/**, **/.codex/**, **/.cursor/**, **/.gemini/** or **/.agents/** (the folder's own path
  // included), or a **/.mcp.json; letter case ignored, at any depth. Settings, and agent and skill frontmatter, can hold hooks
export const KIT_SKILL_DIRS: readonly string[];   // Task 5's SKILL_DIRS: ['.claude/skills/izzy-ds', '.agents/skills/izzy-ds', '.cursor/skills/izzy-ds']
export function inKitSkillDir(p: string): boolean;   // inside one of KIT_SKILL_DIRS, in exact case
export type ProtectedKind = 'agent' | 'automation';
export function protectedKind(p: string): ProtectedKind | null;
  // 'agent': the VS Code / Copilot agent files outside the agent folders, as VS Code's agent customisation docs name them
  // (https://code.visualstudio.com/docs/agent-customization: hooks, MCP servers, custom instructions, prompt files, custom
  // agents, agent skills): .github/hooks/**, .github/agents/**, .github/prompts/**, .github/instructions/**, .github/skills/**,
  // .github/copilot-instructions.md, .vscode/mcp.json, .vscode/settings.json (its chat.hookFilesLocations, chat.useHooks and
  // other chat.* locations); AGENTS.md, Codex's AGENTS.override.md (round 8), CLAUDE.md and CLAUDE.local.md at any depth (Claude Code's memory docs load nested
  // CLAUDE.md and CLAUDE.local.md); *.code-workspace at any depth (workspace settings). 'automation': .github/workflows/**, .github/actions/**,
  // .gitlab-ci.yml, .gitlab/**, .circleci/**, azure-pipelines.yml, bitbucket-pipelines.yml, Jenkinsfile, .buildkite/**,
  // .husky/**, lefthook.yml, .lefthook.yml, .pre-commit-config.yaml, and the review policy CODEOWNERS, .github/CODEOWNERS and
  // docs/CODEOWNERS. Letter case ignored
export function isWatchedPath(p: string, packageDir?: string): boolean;
  // agent configuration by name; AGENTS.md / AGENTS.override.md / CLAUDE.md / CLAUDE.local.md / *.code-workspace anywhere; a
  // protected root; and every protected project name (round 9, I-1): the PROTECTED files (.izzy-ds/config.json, baseline,
  // .izzy-ds/codeowners, PRODUCT.md, .gitignore), tokens and specs at the root and under packageDir, gradle at any depth and
  // package.json by name at any depth. readAgentLinks records their links and searches real folders among them for more
export function isLineKind(p: string): boolean;
  // a file the kit edits by lines, so a reversal there may compare lines: .toml, .yml/.yaml, .md, .gitignore, CODEOWNERS,
  // .properties, .gradle/.kts, .swift, .txt, plus Xcode's project.pbxproj (Plan 5 Task 10), AndroidManifest.xml (Plan 6
  // Task 11) and astro.config.* (Plan 4 Task 15). Every other file must be JSON as written on both sides
export const IZZY_HOOK_MARKER = 'node_modules/izzy-ds/dist/cli/index.js';   // a substring of every packageDir's hook entry path (Task 5)
export function isIzzyHookEntry(entry: unknown): boolean;   // a loose test kept for Task 2's own tests; no task gates on it
  // true for a hook entry whose `command`, any `args` element or `commandWindows` contains IZZY_HOOK_MARKER.
  // Nothing decides on it: json-hook-strip, the update rule, Task 5's merge, Task 21's plugin self-skip and Task 22's hooks area use isKitHookHandler
export function isKitHookHandler(entry: unknown): boolean;
  // a handler in exactly the shape Task 5 writes, for packageDir prefix P ('' or '<packageDir>/'), and no other key:
  // Claude Code { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/<P>node_modules/izzy-ds/dist/cli/index.js',
  // 'hook', '--agent', 'claude-code', '--source', 'project'], timeout?, statusMessage? }; Codex { type: 'command',
  // command: 'F="$(git rev-parse --show-toplevel)/<P>node_modules/izzy-ds/dist/cli/index.js"; [ ! -f "$F" ] || node "$F" hook
  // --agent codex', commandWindows: 'node <P>node_modules/izzy-ds/dist/cli/index.js hook --agent codex', timeout?, statusMessage? }.
  // json-hook-strip, the update rule and Task 5's merge use it; a matcher group goes only when it holds nothing but these and
  // no key besides matcher and hooks
export const DEPENDENCY_MANIFESTS: readonly string[];   // ['package.json', 'gradle/libs.versions.toml']; 'package.json' is matched at '<config.packageDir>/package.json'
export const HOOK_HOSTS: readonly string[];             // ['.claude/settings.json', '.codex/hooks.json']
export const SCHEMA_BEARING: readonly string[];         // ['.izzy-ds/config.json', 'specs/**/*.md']

// finalize.ts
export async function finalizePlan(root: string, draft: PlanDraft, pkgRoot?: string, env?: NodeJS.ProcessEnv): Promise<Plan>;   // Plan.kitVersion = kitVersion(pkgRoot)
  // env (added by Task 3, review I-4): locates the per-user apply lock; while an apply holds it, PlanError('locked')
// types.ts (Task 1's file): PlanDraft gains kitBlocks?: Record<blockKey, string>, the kit's own text for each
// REGENERATED_KIT_BLOCKS block, regenerated by the planner (agentsBlock(pkgRoot), '@AGENTS.md', the CODEOWNERS block per
// Task 7's line rule, Task 4's state block, Task 12's product facts): for remove (Task 16) the text the kit writes now; for
// init, adopt, sync and update the installed version's text, or the current one when the planner can't regenerate older
// versions. Not part of the plan. ApplyStep gains confirm?: 'needs-confirmation', which finalizePlan sets on an init, adopt,
// sync or update managed block that replaces or empties an existing REGENERATED_KIT_BLOCKS block whose content isn't
// kitBlocks[key] (team text in pre-existing izzy-ds markers, or text that only matches a manifest digest): the step is kept,
// not a conflict, and applying it needs consent. A block the kit creates fresh (no markers yet) isn't marked. Such a step
// also carries expect?: string, the kitBlocks text it was compared with, for applyConfirmation
export type Confirmation =
  | { kind: 'none' }
  | { kind: 'ask'; paths: string[]; prompt: string; answer: 'init' | 'adopt' | 'sync' | 'update' | 'remove' }   // show those steps' re-rendered diff, then confirm
  | { kind: 'refuse'; exitCode: 2; message: string };
export function planConfirmation(plan: Plan, opts: { isTTY: boolean; yes: boolean }): Confirmation;   // finalize.ts
  // every remove plan asks ('Type remove to apply this plan: '); an init, adopt, sync or update plan asks when a step is marked
  // needs-confirmation ('Type <command> to apply this plan: '). opts.yes (--yes) skips the prompt, on a terminal too. With
  // neither a terminal nor --yes: refuse, exit 2, 'a remove plan needs confirmation: run izzy-ds apply in a terminal, or pass
  // --yes after reading the plan diff' or 'izzy-ds <command> would replace edited text in <paths>; review the diff and re-run
  // with --yes'
```

- **Classification** (spec §9.3). Paths are checked in this order. Letter case is ignored only where a match tightens (state, build-only, the role files, generated), because the default macOS and Windows file systems ignore it; the kit class grants writes, so it needs an exact-case match. A `<literal>/**` or `**/<literal>/**` glob covers the whole folder, dot entries included, and the folder's own path (Plan 0's `expandRepoGlobs` reads a folder exclude the same way; `matchesGlob`'s `**` skips dot entries). Exact-case matches don't use `matchesGlob`, which on macOS ignores case in wildcard segments:
  1. `state`: `.izzy-ds/plan.json`, `.izzy-ds/plan.diff`, `.izzy-ds/journal.json`, `.izzy-ds/manifest.json`, `.izzy-ds/staging/**`, `**/.izzy-ds/cache/**`, `.izzy-ds/adoption/**` and `.izzy-ds/adoption-report.md`, and any path with a `.git` or `node_modules` segment. So every step kind is refused there, including a kit create under `.git/hooks/`.
  2. Depending on `config.role`. `finalizePlan` builds the ownership from the virtual tree's config, so a plan that creates a consumer config classifies the root copies as generated. With no config at all, the role is treated as `both`:
     - In a consumer, `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` are `generated`. They are the home's root copies, and only `sync` writes them.
     - In home or both, `DESIGN.md` and `.impeccable/design.json` are `build-only`. Only `izzy-ds build` writes them (Plan 1), because they mix generated parts with the project-owned DESIGN.md prose and the impeccable-owned sidecar `components` and `narrative`.
  3. `generated`: `tokens-dist/**`, `specs/index.md`, `.izzy-ds/home/**`, every `config.platforms[p].generated` glob, and every `registry.generated[p]` path. `tokens-dist/registry.json` is read only when the config exists with role `home` or `both`, so a foreign one in a new project never blocks `init`. With a home or both config already on disk, a broken registry is a plan error naming `<cliCommand> build`. When only the plan creates that config, a registry that isn't izzy-ds's is ignored for classing, and `finalizePlan` reports the conflict `tokens-dist/registry.json is in the way and isn't izzy-ds's`, whatever the step order.
  4. `kit`: `KIT_CREATE_GLOBS` (round 7, derived from the plan text: every path a task creates as a kit file, exact case), unless the path, through any link, is also a protected file that isn't a kit create (round 8, R7-2: with `AGENTS.md -> .izzy-ds/android/AGENTS.md`, the target is an agent file). These come after generated, so a packageDir kit file under `tokens-dist/` is generated. A kit-looking path no task creates (`.izzy-ds/web/screenshots/**`, `.izzy-ds/reviews/**`, `.github/workflows/izzy-ds-deploy.yml`) isn't kit.
  5. `kit`: a `manifest.files` key counts only when it is in `KIT_CREATE_GLOBS` (round 7, M-6): it matters only for a step's spelled path whose real path lies elsewhere. And only through the documented agent-folder links: `kitPathTrusted` (round 8, R7-1) — no directory on the spelled path is a symlink except `.claude`, `.agents` or `.cursor` at the root (`.claude -> tools/claude`). A link at or inside a kit folder (`.izzy-ds/android -> ../src`, `.claude/skills/izzy-ds -> ../../src`, `.claude/skills/izzy-ds/x -> ../../../src`) or at `.izzy-ds` leaves the real path `project`, in `assertPlanAllowed` and in finalizePlan's kit replace and delete decisions. It comes after the generated class so the manifest never overrides it, and never applies when the path, the key or any name either has through a link is a protected file: a protected project file `.izzy-ds/config.json`, `.izzy-ds/baseline.json`, `.izzy-ds/codeowners`, the CODEOWNERS files, `tokens/**`, `specs/**`, `PRODUCT.md`, any `package.json` or `gradle/libs.versions.toml`, the `HOOK_HOSTS`, `AGENTS.md`, `CLAUDE.md` and `.gitignore`. Nor agent configuration (`isAgentConfigPath`, by name or through `AgentLinks`) outside `KIT_SKILL_DIRS`: a planted manifest entry for `.claude/settings.local.json`, `.cursor/hooks.json` or `.mcp.json` would let `update` delete a local `disableAllHooks` or deny rule, so such a path stays `project` and an `update` delete there is refused with `project-delete`. Nor a `protectedKind` file outside `KIT_CREATE_GLOBS` (round 7, I-2: a workflow, `.vscode/settings.json`, a nested `AGENTS.md`, …), so the only protected paths that can be kit are the kit's exact workflow files and skill folders. Any other manifest key is ignored and the path stays `project`, so a planted manifest naming `src/app.tsx` gets `project-delete` under `update`. `loadManifest` refuses keys at state paths.
  6. `project`: everything else.
  - Letter case is folded with full case folding after NFC (`ſ` → `s`, `ﬁ` → `fi`, `ẞ`/`ß` → `ss`). This is defence in depth: manifest keys, journal paths and every step path must already pass `isKitAuthoredPath` or `isProjectEditPath`.
  - `assertPlanAllowed` checks each step's spelled path and its real path through any symlinked directory, and both must permit the step. So with `docs-cache -> .git`, a step on `docs-cache/HEAD` is a `state` step and is refused.
    - The real path gives the class. Journal and manifest entries are still matched by the spelled path, the one `init` wrote through, so `remove` can undo kit work under `app -> packages/app` (`ownership.classify(real, spelled)`).
    - A real path that differs from the spelled one only by `fold` (an NFD-stored folder, another letter case) with no symlink on the way (an `lstat` of each directory) is the same file, and isn't re-checked. A refusal mentions a symlink only when one is there.
  - For a `create`, the class is the step's declared `owner`, so an adapter's new kit file at an unlisted path, such as Plan 4's states route, counts as kit. If the path already classifies as `state`, `build-only`, `generated` or `kit` and that differs from the declared owner, the step is refused.
- **The mutation table, as rules** (spec §9.3). Any step on a `state` or `build-only` path is refused for every command.

| Step | Allowed for |
|---|---|
| `create` on a project path | `init`, `adopt` |
| `create` on a generated path | `init`, `adopt`; `sync` only under `.izzy-ds/home/` and for a consumer's three root copies |
| `create` on a kit path | `init`, `adopt`, `update` |
| `record` on a kit path (issue #207, 2026-12-25; made by `finalizePlan` only) | `init`, `adopt`, `update` |
| `integrate` on a project path | `init` and `adopt`: any path. `sync`: only `.izzy-ds/config.json`, and only when before and after parse to objects that differ only in `home`, both sides hold a `home` object with the same `url`, and only its `ref`, `commit` and `digest` change. `update`: `DEPENDENCY_MANIFESTS`, or `HOOK_HOSTS` when the two sides differ only in handlers `isKitHookHandler` matches (equal once those are stripped, with every emptied container removed or with only the containers `after` adds removed, so a group merged into the team's own empty event list counts), and every handler `after` adds sits where Task 5 puts it: in `hooks.PostToolUse`, in a group of its own (keys `matcher` and `hooks` only) with the host's exact matcher (`Edit|Write` in `.claude/settings.json`, `apply_patch|Edit|Write` in `.codex/hooks.json`), the host's handler kind, and the configured packageDir's prefix (round 7, M-3). `migrate`: `SCHEMA_BEARING`. `remove`: the exact inverse of a journal edit, only when `isStrictSubtraction(edit.before, edit.after)` (otherwise rule `remove-adds-content`, `journal edit would add content; remove it by hand`), or that edit's `reverse` applied to `before` (always a strict subtraction). On a `HOOK_HOSTS` file the result must also be the json-hook-strip of `before` (rule `remove-hook-host`, below) |
| `set-platform-config` | `init`, `adopt` |
| `managed-block` (only when the host classifies as `project`, rule `managed-block-class`) | `init`, `adopt`, `update`; `sync` only with marker `izzy-ds` on a CODEOWNERS path; `remove` only with block `''` |
| `delete` | kit: `update`, `remove`. generated: `sync`, under `.izzy-ds/home/` (never `.izzy-ds/home/tokens-dist/artifact.json`) and for a consumer's three root copies. project: `remove` only, for a host file that a journal entry lists in `created` (Task 16); a `HOOK_HOSTS` file only when the json-hook-strip of its content leaves `{}` |
| `run` | `init`, `adopt`, `update`, `remove`; `migrate` only `['izzy-ds','build']` |

- **`remove` on agent configuration** (rule `remove-hook-host`). Dropping `"disableAllHooks": true`, a matcher that never matches, `permissions.deny`, or a line that keeps an agent or skill definition's frontmatter (and its `hooks:`) from being read only deletes content, yet it switches a hook on. A step's agent names are its spelled and real paths that pass `isAgentConfigPath`, by name or through `AgentLinks` (a link that differs from the path only by `fold` is the same file, not another name). Every one must permit the step:
  - In `KIT_SKILL_DIRS`, only a `delete` of a path that classifies as `kit` and that `manifest.files` lists (by spelled path).
  - On a `HOOK_HOSTS` file (the two root hosts, letter case ignored), only an `integrate` whose `after` is a json-hook-strip of `before` (checked after the journal rule): with every emptied container removed, with a journal edit's own strip on that path (its `created`), or with the union of their `created` (what Task 16 plans). Each only removes izzy-ds entries and containers they empty, so a planted `created` can only keep more. `after` is that strip's text itself, or a text that passes `readJsonSource` with the same tree (`sameJsonNode`: member order, number lexemes), so the byte-identical exact inverse of the kit's own edit passes. Or a `delete` of a file a journal entry lists in `created` whose content strips to `{}`; `assertPlanAllowed` supplies that content (the disk's at the step's digest, or what an earlier step leaves), and `assertAllowed` alone has none and refuses the delete.
  - Anywhere else in agent configuration (`web/.claude/settings.json`, `.claude/agents/*.md`, `.claude/skills/*/SKILL.md`, `.claude/settings.local.json`, `.cursor/hooks.json`, `.gemini/**`, any `.mcp.json`), nothing.
  - A `create` is left to the table, which refuses every `remove` create.
- **`remove` on other protected files** (round 6). Two groups of files sit outside the agent folders, and deleting a line in either can still switch something on: an `if: false` in a team workflow, a CODEOWNERS line, an instruction or hook in a VS Code agent file. `protectedKind` names them: the VS Code / Copilot agent files (`agent`) and CI, automation and review-policy config (`automation`). They are matched by spelled and real path, and through `AgentLinks`. A `remove` step there is allowed only as:
  1. a `delete` of a `kit` file whose digest is `manifest.files[spelled].digest` (Task 6's workflow);
  2. an emptied managed block, only for the kit's own (path, marker) pairs, `PROTECTED_KIT_BLOCKS` (round 7, I-3: planted marker lines can wrap team text). `finalizePlan` empties one only while its content equals what the kit writes there now, `draft.kitBlocks[blockKey]`, regenerated by the planner from Task 5's `agentsBlock()`, the CLAUDE.md import line and Task 7's `codeownersSteps`, never the manifest's digest. Another pair is the conflict `isn't izzy-ds's own block; kept`, and other content, or no regenerated text, is the conflict `this block isn't the text izzy-ds <version> writes; run izzy-ds update (or build / sync) first, then remove — or remove the block by hand` (round 8, R7-6; it fails closed). Under `remove` the same regenerated-text rule covers every `REGENERATED_KIT_BLOCKS` pair, the `.gitignore` state block and PRODUCT.md's product facts included (round 9, M-2): their manifest digest vouches for nothing. A kit `create` whose path fails `kitPathTrusted` is the conflict `a symlinked folder leads this kit file elsewhere; izzy-ds writes kit files only where no link redirects them` (round 9, M-3), the documented agent-folder links excepted. `assertAllowed` refuses another pair with the rule below; a host that isn't a project file keeps the table's `managed-block-class`;
  3. a `delete` of a file a journal entry lists in `created` whose content is empty apart from whitespace: the host whose block step 2 emptied. `assertPlanAllowed` supplies that content, from the disk or from what an earlier step leaves (it applies a managed block with `upsertBlock`), and `assertAllowed` alone refuses the delete.
  - Anything else is refused: with `remove-hook-host` for an agent file, and with the new rule `remove-protected` for automation and review policy. A create, and a delete the table refuses anyway (not journal-created), keep the table's rule. `update` keeps its own rules for these paths.
- **Threat model and the accepted residual.** The journal and manifest are repo content, so a commit can plant them. The principle (round 7) is derive, don't trust: on a protected path the kit acts only on what it can regenerate itself. So a planted journal or manifest can't add content, delete a protected file or switch on an agent hook or automation: every protected path is matched by name, real path and link; `remove` there deletes only kit files at their manifest digest and empty hosts it created, and empties only the kit's own blocks holding the kit's regenerated text; and a manifest makes nothing kit outside `KIT_CREATE_GLOBS`, so it can't reach an unprotected project file either. What remains: for files outside every protected set, a planted journal can still make `remove` delete content the kit never added. A planted manifest can't, since its keys count only inside `KIT_CREATE_GLOBS`. Each such deletion is a removed line in the plan diff, and Task 16's `remove` shows that diff and needs explicit confirmation before it applies.
- **Run steps** (Task 3 review I-2, the tool-trust ruling). A plan's install steps execute the project's own install scripts and package-manager config (`.npmrc`, `.pnpmfile.cjs`, `.yarnrc.yml`), as `npm install` would. That is accepted: they are trusted like the project's own build, the plan diff lists each command, and the confirmation names what they execute. Content committed under `node_modules` is not trusted: apply refuses every run step (installs, `izzy-ds build` and the rest: each executes code reached through `node_modules`) while git tracks any path in a `node_modules` folder anywhere in the repository, as the shared listing `trackedNodeModulesSync` (`src/check/git.ts`, design §7.2) finds it, and names the way out in two steps (round 5, row 5): untrack the folder with `untrackCommand` (`git rm -r --cached ':(top)<folder>'`, `git -C <submodule> rm -r --cached <folder>`, or `git -C <enclosing top> rm -r --cached <folder>`, with the folder to run it in when that isn't the izzy-ds root), then delete the folder and reinstall, or run the step by hand. No program is ever resolved from inside the repo (Task 3's runner); the git for the check is check/git.ts's `findGit` (never from an empty or relative PATH entry or a node_modules folder). Residual: outside a git work tree nothing counts as committed, and an untracked nested repository can't be delivered by a commit (design §7.2).
- **Strict subtraction is read as written** (`readJsonSource`). Members keep their relative order at every depth, since condition order in `exports` decides which file Node loads. Numbers compare by their source lexeme, so `1` isn't `1.0` and `null` isn't `1e400`. A duplicate key on either side is never a subtraction (JSON.parse keeps the last copy, other parsers the first), and neither is a pair where only one side is JSON: a commented `settings.json` can become valid JSON with a top-level `hooks` purely by losing lines. Lines are compared only when neither side reads as JSON to a lenient reader either (`lenientJsonText`: a leading BOM, comments and trailing commas dropped). A JSONC `tsconfig.json` or `.vscode/tasks.json` that keeps its `// parked` comment, or a BOM-prefixed `package.json` that npm reads, could otherwise move a member to the top level by losing lines. izzy-ds never writes commented or BOM-prefixed JSON, so its own edits are unaffected. Round 6 makes this decision by shape too, because readers such as TypeScript and jsonc-parser accept more whitespace (U+00A0, a mid-file U+FEFF, VT, FF, U+2028, U+3000) than any normaliser keeps up with. A side is JSON-like when the path ends in `.json`, `.jsonc` or `.json5`, or when its text opens with `{` after a BOM, Unicode whitespace and comments. If either side is JSON-like, both must pass `readJsonSource`; otherwise the step is refused with `remove-adds-content`. `[` isn't in the rule, so `gradle/libs.versions.toml` still compares by lines. The journal rule checks every name the file has, spelled and real. Round 7 (M-1) closes the shape rule's gaps (a leading U+200B, U+0085, U+180E or any other character): lines are compared only for the kinds the kit itself edits by lines (`isLineKind`), and only with a path; every other file must be JSON as written on both sides, or the step is refused with `remove-adds-content`.

- **Finalisation.** Steps are checked in order against a virtual tree: the disk, overlaid with the steps kept so far. A step on a file that an earlier step creates sees the planned content. A step whose target is itself a symlink (inside the repo, outside it or dangling) is the conflict `is a symlink; izzy-ds never writes through one`, and nothing is read through it. Otherwise the first matching rule wins:
  - `create`: if the path is absent, keep it. If the file is identical, drop the step.
    - Issue #207 (2026-12-25): an identical kit file that `manifest.files` records at another digest isn't dropped. It becomes a `record` step, `{ kind: 'record', path, digest, source, was: { digest, source }, real }`: apply records `digest` and `source` in the manifest and writes no byte of the file. `was` is the entry the plan was made against, `real` the repo-relative place the path led to. Apply checks, under its lock before the transaction and again right before it saves the manifest (on a resumed apply too), that the entry is still `was` and that the path is a regular file at its exact name, reached through no link but an agent folder's, and still in `real`; the path, its place and its bytes are checked once more before the journal names the plan applied. The bytes are read in that place, not through the link again. A resume compares the places before it runs a pending step. A rollback in the process that applied never restores over a manifest that holds no state the apply left. Its bytes are a read-only input of the plan, whatever a run step may change (an install may change its own lockfile, by its exact path). A change of the file while a command runs is never taken for the command's: the apply fails, names the file and leaves it. A name spelled otherwise on disk is a conflict that names that spelling. A `record` step counts as no file step for `runsNeedFileSteps`, and only `finalizePlan` makes one: a draft that brings one is refused. An identical kit file with no entry is still dropped.
    - If the file classifies as `kit` and its current digest equals `manifest.files[path].digest`, keep it as a replacement.
    - If the file is under `.izzy-ds/home/**` and the command is `sync`, keep it.
    - If the file is a consumer root copy, the command is `sync`, and its content equals `.izzy-ds/home/<path>` on disk (the previous sync, not the virtual tree), keep it.
    - If the file is in `manifest.files` and its current digest differs from `manifest.files[path].digest`, it is the conflict `modified locally`.
    - Otherwise it is a conflict, `exists and differs; not overwritten`. For a consumer root copy the reason is instead `a project file is in the way of the home's copy; move its content into the home`. This is the collision Plans 4–6 expect.
  - `set-platform-config`: `mergePlatformPatch` on the virtual `.izzy-ds/config.json`. An unconfigured platform is a conflict. An unchanged result drops the step.
  - `integrate`: if the current content isn't `before`, it is a conflict: `changed since it was computed`. If `before === after`, drop the step.
  - `managed-block`: markers that throw `BlockError` are a conflict. An existing block whose digest differs from a known `manifest.blocks[key]` is a conflict: `edited by hand`. An unchanged block is dropped.
  - `delete`: if the file is absent, drop the step. A kit `delete` whose `digest` isn't `manifest.files[path].digest` (or that the manifest doesn't list) is the conflict `modified locally`. If the file's digest differs from the step's, it is a conflict: `modified since izzy-ds wrote it`. A `delete` of a project path is kept only when its virtual content is empty apart from whitespace, or, for a `HOOK_HOSTS` file, when `isIzzyOnlyHookHost` holds (its json-hook-strip leaves `{}`); otherwise it is the conflict `holds content izzy-ds didn't write; kept`.
- The kept steps then go through `assertPlanAllowed`. `base` records the sha256 (or `null`) of every path a kept file step touches. `createdAt` is copied from the draft, and `kitVersion` is `kitVersion(pkgRoot)`. The plan, without its digest, must pass `planBodySchema` (exported from `plan-file.ts` with `planSchema` and `planShapeProblem`) before the digest is computed, so `finalizePlan` never returns a plan `readPlan` would refuse.
- A config on disk that doesn't parse fails closed: `PlanError('invalid')` naming `.izzy-ds/config.json`, the field, and ``fix or delete .izzy-ds/config.json, then re-run <cliCommand> init``. Planning commands exit 2 with it.
- A directory where `.izzy-ds/config.json` or a step's target should be gives a `PlanError('invalid')` naming that path (`… is a directory, not a file`), never a bare EISDIR. So does a directory at `.izzy-ds/journal.json`, `.izzy-ds/manifest.json` or `tokens-dist/registry.json` (with a home or both config on disk, or for a home `init`): `loadJournal`, `loadManifest` and the registry reads throw `directoryInTheWay(path)`.
- If `journal.pending` is set, `finalizePlan` throws `PlanError('pending')`: `an interrupted apply (<id>) is pending; run izzy-ds apply --rollback` (Task 3, round 13, row 3: only `--rollback` is named, and a per-user record alone holding a transaction, or another run's transaction, is refused the same way, before anything is written).

- [ ] **Step 1: Write the failing tests**

`package.test.ts` (temp package roots from `makeRepo`, with test-input versions):
- `kitVersion(pkgRoot)` returns that `package.json`'s `version`, and `kitVersion()` equals the repo's own `package.json` version.
- `cliCommand(root, '.', pkgRoot)` with package version `9.9.9` returns `npx izzy-ds@9.9.9` when `node_modules/izzy-ds` is absent, `./node_modules/.bin/izzy-ds` when `node_modules/izzy-ds/package.json` has version `9.9.9`, and `npx izzy-ds@9.9.9` when it has `9.9.8`. With `packageDir: 'web'` and `web/node_modules/izzy-ds/package.json` at `9.9.9`, it returns `web/node_modules/.bin/izzy-ds`. No result matches `/npx izzy-ds(?!@\d)/`.

`ownership.test.ts`:
- One classification case for each class, including a `config.platforms.ios.generated` match and a manifest-listed file.
- `loadJournal` on a journal whose edit `path` is `../x`, and `loadManifest` on a manifest with a `files` key `/abs/x`, each throw `PlanError('invalid')`.
- `isIzzyHookEntry` is true when the marker is in `command`, only in `args`, or only in `commandWindows`, and false for an impeccable hook entry with its 4.7.0 command (a test input copied from Task 4's table), `null` and a string.
- A kit `create` at `src/pages/[locale]/izzy-ds/states/[component]/[state].astro` is allowed for `init`. A `create` declared `project` on a path under `tokens-dist/` is refused.
- One allowed and one refused case for every row of the table. The refusal message names the command, the step kind, the path and the rule.
- A `sync` integrate on config.json that changes `home` and `prefix` is refused with rule `sync-home-only`.
- An `update` integrate that adds a non-izzy-ds hook to `.claude/settings.json` is refused.
- Every command is refused on `.izzy-ds/journal.json`, and in a `both` repo on `DESIGN.md` and `.impeccable/design.json`. In a consumer, `DESIGN.md` is generated, so `sync` and the consumer setup of `init` may create it, and `update` may not.
- A `remove` `delete` of `CLAUDE.md` is allowed when a journal entry lists `CLAUDE.md` in `created`, and refused with rule `project-delete` when none does. `sync` may not delete `.izzy-ds/home/tokens-dist/artifact.json`.
- `set-platform-config` is allowed for `init` and refused for `update`.

`finalize.test.ts` (on `makeRepo`):
- A `create` on an absent path is kept, an identical one is dropped, and a differing one becomes a conflict while the file stays byte-identical.
- A kit `create` over an unchanged kit file (its digest matches the manifest) is kept. Over a modified one it becomes the conflict `modified locally`, and the file stays byte-identical.
- A `remove` `delete` of a journal-created `CLAUDE.md` whose virtual content is `'\n'` is kept; over `'team note\n'` it becomes the conflict `holds content izzy-ds didn't write; kept`.
- The plan's `createdAt` is the draft's, and `kitVersion` is `kitVersion()`.
- An `integrate` whose `before` isn't the current content becomes a conflict.
- A `managed-block` over a hand-edited block, and one over unbalanced markers, each become a conflict, and neither throws (Review Focus 3).
- `base` records sha256 or `null` for every touched path.
- A `create` of `.izzy-ds/config.json` followed by a `set-platform-config` for `web` finalises against the planned contents, not the disk.
- In a consumer whose root `DESIGN.md` was hand-written, a `sync` `create` of it becomes the `in the way` conflict. When the file equals `.izzy-ds/home/DESIGN.md`, the step is kept.
- A pending journal transaction makes it throw `PlanError` code `'pending'`.

Fix round 1 (rulings C1, I1–I3, M1–M6), across `ownership.test.ts`, `finalize.test.ts` and `user-dir.test.ts`:
- `loadJournal` refuses the poisoned journal, whose pending rollback targets `.git/config` and a project file. It also refuses each part alone: a state backup key, a value other than `backupPath(id, key)`, a value with `sha256:` in the path, and ids or digests that aren't `sha256:<64 hex>`.
- `.git` and `node_modules` segments classify as `state`, so a kit create under `.git/hooks/` is refused.
- Manifest keys are ignored on generated and protected project paths, and refused at state paths or under `.git`. The kit class and the `migrate` permission match only in exact case.
- `tokens-dist/registry.json` is read only for a home or both config.
- Managed blocks are refused outside project files (`managed-block-class`).
- `sync` keeps `home.url`.
- `assertPlanAllowed` classifies each step with the config the earlier steps leave.
- A kit delete off the manifest digest is the conflict `modified locally`.
- The plan schema runs before hashing.
- Symlinked targets are conflicts.
- A broken config and a broken registry each give a plan error naming the fixing command.
- `userStateDir` and `pendingRecordPath` follow the trust-file rules.

Fix round 2:
- Each of `ſ`, `ﬁ`, `ß`, `ẞ`, a trailing dot, a trailing space, `::$DATA` and `GIT~1` is refused in the manifest, in the journal (as `created` and as `edits` paths) and as a step path. The states route passes `isKitAuthoredPath`, and a folded alias such as `.izzy-dſ/journal.json` classifies as `state`.
- With `docs-cache -> .git`, `assertPlanAllowed` and `finalizePlan` refuse a delete and a kit create through it (rule `state`). A step through a symlinked directory whose real path is permitted passes.
- The reviewer's probe, a planted `before` that adds a command hook to `.claude/settings.json`, is refused with `remove-adds-content`. So is a line-based `before` with a changed line. An add-only edit's exact inverse is allowed.
- A foreign `tokens-dist/registry.json` under a planned home or both config is the conflict `tokens-dist/registry.json is in the way and isn't izzy-ds's`, with the same plan whichever order the steps come in.
- A directory at `.izzy-ds/config.json` or at a step's target gives a `PlanError` naming the path.
- `tokens-dist/.izzy-ds/web/x` classifies as generated.

Fix round 3 (ruling 1a, the two path classes):
- The states route is allowed as a kit create.
- Integrates into `app/(marketing)/layout.tsx` and `My App.xcodeproj/project.pbxproj`, and a managed block in `My App/notes.md`, are allowed. `finalizePlan` keeps the Xcode integrate.
- `package.jſon` and `AGENTſ.md` are refused in both classes.
- A kit create with a space or a `(` is refused.
- A kit file key with a space is refused in the manifest. Block hosts, journal paths and backup keys with spaces load.
- Non-NFC text, a control character, `ς` and `~12` are refused as project-edit paths.

Fix round 4 (task-2-round4.md: R1–R8, B1, B2):
- R1: a planted `before` that is JSON with a top-level `hooks`, over a current `settings.json` that isn't JSON (a `//` comment) and differs only by lost lines, is refused with `remove-adds-content`, on `.claude/settings.json` and on a `.txt` name. Two text sides still compare by lines.
- R2: a planted `before` that reorders `package.json` `exports` conditions is refused; so is a reordered top-level object and a reordered integer-like key.
- R3: `null`→`1e400`, `1`→`1.0` and two long integers that parse equal are not subtractions; a json-unset over a file with `1.0` returns null.
- R4: `{"hooks": <command>, "hooks": {}, …}` as `before` is refused, as is a duplicate key in the current file, nested, or spelled `\u0061`; `applyReversal` returns null for a text with a duplicate key.
- R5: a json-unset of `disableAllHooks` or `permissions.deny`, and exact inverses that drop `disableAllHooks` or a matcher, are refused with `remove-hook-host` on both hook hosts and on `.Claude/Settings.json`, and through `cfg -> .claude` and `.codex -> tools/codex`. The strip result is allowed with a journal edit behind it. An integrate to `''` and an empty managed block are refused. A delete is allowed only for a journal-created host whose content strips to `{}` (also after a strip earlier in the plan), and `finalizePlan` keeps it while a host with the team's permissions is the `holds content` conflict. Every remove step on the four other agent config files is refused; `init` may still integrate `.mcp.json`.
- R6: `.g<U+200C>it/config`, `<U+FEFF>.git/config`, `.git<U+200E>/config`, `.izzy-ds/manifes<U+200C>t.json`, a soft hyphen and a bidi isolate are refused in both classes, as step paths, journal paths and manifest block hosts.
- R7: `CON`, `nul.txt`, `aux`, `.izzy-ds/web/COM1.css`, `lpt9.md`, `Prn.tar.gz`, `conin$`, `CONOUT$.log`, `com¹`, `lpt³.txt` and `NUL .txt` are refused in both classes and in the journal and manifest; `console.log`, `com10.md`, `auxiliary.md` and `CON-notes.md` pass. The planted remove delete of `aux` is refused with `repo-path`.
- R8: a directory at `.izzy-ds/journal.json`, `.izzy-ds/manifest.json` or `tokens-dist/registry.json` (on disk and for a home `init`) is a `PlanError('invalid')` naming the path.
- B1: an NFD-stored `Café` folder with NFC steps finalises with its conflict listed, and update replaces and deletes kit files under `.Claude/skills/izzy-ds/` (each where the volume folds). On a case-sensitive volume `specs -> SPECS` is still re-checked.
- B2: with `app -> packages/app`, `remove` deletes the journal-created `app/notes.md` and reverts `app/x.json`; `update` deletes a manifest-listed skill file through a symlinked skill folder; a link into `.git` is still refused with `state`.

Round 5 (task-2-round5.md: F1–F7):
- F1: with `.claude -> tools/claude`, `.claude/settings.json -> ../agent/settings.json`, `.codex -> tools/codex` and `.claude/settings.local.json -> ../agent/local.json`, a planted remove that drops `disableAllHooks` from the target is refused with `remove-hook-host` (through `assertPlanAllowed` and `finalizePlan`); the strip result through `.claude -> tools/claude` is allowed; a planted manifest entry reached through it is `project` and its `update` delete is `project-delete`.
- F2: the JSONC repro (a kept `// parked` line) on `tsconfig.json` and `.vscode/tasks.json` is `remove-adds-content` (on `.gemini/settings.json`, `remove-hook-host`); the BOM `package.json` repro and a trailing-comma pair are not subtractions; plain text with `//` lines and quotes still compares by lines.
- F3: a planted manifest listing `.claude/settings.local.json`, `.cursor/hooks.json`, `.mcp.json`, `.cursor/mcp.json`, `.gemini/settings.json`, `.claude/agents/reviewer.md`, `web/.claude/settings.json` and `web/.mcp.json` classes each `project`, and `update` deletes are `project-delete`; the three kit skill folders stay `kit`.
- F4: json-hook-strip gives a team-formatted settings.json (4-space indent, one-line arrays, aligned values; a handler beside the team's; a whole `hooks` member in a one-line file; CRLF and tabs with the group first) back byte for byte, and json-unset a CRLF/tab `package.json` with `1.0`, `1e3` and `"10"` after `"b"`; `init` then `remove` through `finalizePlan` keeps both the strip and the exact inverse; on a hook host the exact inverse of a re-rendering kit edit passes by tree, and a tree that isn't the strip result is refused. (Round 4's `1.0` json-unset now applies and keeps `1.0`.)
- F5: frontmatter-hook repros in `.claude/agents/`, `.claude/skills/team/`, `.Claude/agents/` and `.agents/skills/team/`, `web/.claude/settings.json` (strip included), and deletes and empty blocks under `.gemini`, `.cursor/rules`, `.agents`, `docs/.codex`, `packages/app/.mcp.json` and `.CODEX` are refused with `remove-hook-host`; `docs/claude/notes.md` and `docs/my.mcp.json` aren't agent paths. In the kit's skill folders a manifest-listed delete is allowed (also under `.Claude/skills/izzy-ds/` where the volume folds), while an integrate, an empty block and an unlisted delete are refused; `.claude/skills/izzy-ds -> ../agents` is refused for `remove` and `update`.
- F6: a file at `.izzy-ds` makes `loadJournal`, `loadManifest` and `finalizePlan` throw `PlanError('invalid')` naming `.izzy-ds`.
- F7: `readJsonSource` reads 256 levels (arrays, objects, a scalar at the 256th) and refuses 257.

Round 9 (task-2-round9.md: I-1, M-1 to M-8):
- I-1: links at `package.json`, `tokens`, `specs`, `gradle`, `PRODUCT.md`, `.izzy-ds/codeowners` and `web/package.json` into `.izzy-ds/android/**`, each with a planted manifest key, give `project-delete` under `update` and `remove`, and `finalizePlan` drops the delete.
- M-1: a record file at 0666, a symlinked one and a folder in its place are `PlanError('user-dir')`, for `assertPlanMadeHere` and `recordPlan`.
- M-2: under `remove`, planted `izzy-ds-state` markers around `.env` / `*.pem` and a planted PRODUCT.md product-facts block are the R7-6 conflict; holding `kitBlocks`, both are emptied.
- M-3: a kit create through `.izzy-ds/android -> ../.github/workflows` is the conflict `a symlinked folder leads this kit file elsewhere; …`; one through `.claude -> tools/claude` is kept. (Task 3 review I-1: `assertPlanAllowed` refuses the same kit create or kit delete with rule `kit-through-link`, so a link made after `writePlan` is refused at apply time; Task 3 tests it.)
- M-4: 8 concurrent `recordPlan`s in one repo and 4 repos at once record every digest.
- M-5: `applyConfirmation` on a forged plan is `tampered`, not `none`.
- M-8: a symlinked state folder is `PlanError('user-dir')`, and its target's mode is left alone.

Round 8 (task-2-round8.md: R7-1 to R7-8):
- R7-1: the three link repros (`.claude/skills/izzy-ds/x -> ../../../src`, `.izzy-ds/android -> ../src`, `.claude/skills/izzy-ds -> ../../src`) and a linked `.izzy-ds`, each with a planted manifest key at the target's digest, are refused under `update` (`project-delete`) and `remove`, and finalizePlan doesn't keep the delete; `.agents -> tools/agents` above the skill folder still lets `update` delete a listed skill file.
- R7-2: `AGENTS.md -> .izzy-ds/android/AGENTS.md`, `.github/hooks -> ../.izzy-ds/ios/IzzyDSTestKit/hooks` and `.github/workflows -> ../.izzy-ds/android/wf` make their targets `project` (`update` delete `project-delete`).
- R7-3: `sync` marks a CODEOWNERS kit block holding a team line (planted digest) and refuses it without `--yes` (`izzy-ds sync would replace edited text in .github/CODEOWNERS; …`), asks `Type sync …` on a terminal, and replaces a block holding the regenerated text without asking.
- R7-4: in `consent.test.ts`, a planted plan.json and one edited with a recomputed digest (the mark dropped) are `tampered` (`plan.json was not made by izzy-ds on this machine; re-run the command`), the record is per repo, a plan swapped after confirmation is `tampered`, and `applyConfirmation` asks for an unmarked plan whose protected block on disk isn't `expect`.
- R7-5: init, adopt and update steps that empty a protected kit block holding team text are marked.
- R7-6: remove over a kit block that isn't this version's text names `izzy-ds update (or build / sync)` in its conflict.
- R7-7: planted line deletes in `AGENTS.override.md` (root, nested, any case) are `remove-hook-host`.
- R7-8: planted `izzy-ds-state` markers around `.env` and `*.pem` (planted digest) are `needs-confirmation` under init and update; PRODUCT.md's product facts too.

Round 7 (task-2-round7.md: I-1 to I-4, M-1 to M-6):
- I-1: `.claude -> node_modules/cfg` with `cfg/settings.local.json` linking out makes the planted remove on its target `remove-hook-host`, and a link below `.codex/git -> ../.git/cfg` is found.
- M-2: 70 packages each with `.claude -> ../../.claude` read without error (71 links to `.claude`); past `budget.entries` the walk stops with `too many agent-config links (> 50 directory entries read); remove the symlink loops under .claude`; the 200-link loop still stops with the named error.
- I-2, I-4, M-6: a planted manifest naming workflows (`izzy-ds-deploy.yml` too), `.vscode/settings.json`, `.vscode/mcp.json`, `.github/hooks/guard.json`, copilot-instructions, `.husky/pre-commit`, `.pre-commit-config.yaml`, `Jenkinsfile`, nested `AGENTS.md` and `CLAUDE.md`, `CLAUDE.local.md`, `team.code-workspace`, `src/app.tsx`, `docs/guide.md`, `.izzy-ds/web/screenshots/*` and `.izzy-ds/reviews/*` leaves each `project` (`project-delete` under `update` and `remove`); the four kit workflows and the skill folders stay kit; the packageDir globs follow `packageDir`; a kit-glob spelled path through `.claude/skills/izzy-ds -> ../../.github/workflows` is `project`.
- Follow-up: under `init` and `adopt`, pre-existing izzy-ds markers around team text in root `AGENTS.md` mark the step `needs-confirmation`; `planConfirmation` refuses (`izzy-ds init would replace edited text in AGENTS.md; …`, exit 2) without a terminal and `--yes`, asks `Type init to apply this plan: ` (and `adopt`) on one, and is `none` with `--yes`; a block the kit creates fresh isn't marked.
- Follow-up: under `update`, planted izzy-ds markers and a planted digest around team text in root `AGENTS.md` leave the step kept with `confirm: 'needs-confirmation'` and no conflict; `planConfirmation` refuses it (exit 2, the update message) without a terminal and `--yes`, asks `Type update …` on one, and is `none` with `--yes`. A block holding the installed version's regenerated text is replaced silently; one checked only against the current text confirms; an unprotected block is never marked; every remove plan asks.
- I-3: `remove` empties only `PROTECTED_KIT_BLOCKS` on protected files (others `remove-protected` / `remove-hook-host`); planted blocks in a workflow, a nested AGENTS.md and copilot-instructions are the conflict `isn't izzy-ds's own block; kept`; the kit's CODEOWNERS, AGENTS.md and CLAUDE.md blocks are emptied when they hold `draft.kitBlocks`, and the planted CODEOWNERS line in the kit's own markers is `edited by hand`, as is a kit block with no regenerated text.
- I-4: planted line deletes in `packages/web/CLAUDE.md`, `CLAUDE.local.md` and `packages/web/CLAUDE.local.md` are `remove-hook-host`.
- M-1: a lead U+200B, U+0085, U+180E or `x` before `{` on `.eslintrc` is `remove-adds-content`, on `team.code-workspace` `remove-hook-host`; the twelve line kinds still compare by lines; with no path, text never does.
- M-3: `update` adds a hook handler only with the configured prefix, Task 5's matcher, `PostToolUse` and the host's handler kind (`evil/`, a missing `web/`, `.*`, `PreToolUse` and swapped kinds are `update-integrate`).

Round 6 (task-2-round6.md: R5-1 to R5-5):
- R5-1: `isAgentConfigName` is true for `.claude`+ZWNJ, BOM+`.claude`, `.cla`+RLO+`ude`, `.co`+ZWJ+`dex` and `.mcp`+WJ+`.json`, and `fold('.g'+ZWNJ+'it')` is `.git`. The three links `.claude`+ZWNJ, BOM+`.claude` and `.cla`+RLO+`ude` -> `tools/x` make a planted manifest entry `project` (`update` delete `project-delete`), and a planted remove of `disableAllHooks` there `remove-hook-host`. On a scratch HFS+ image (macOS, no sudo, skipped elsewhere) `.claude`+ZWNJ is read as `.claude`, and the planted entry is `project`.
- R5-2: lifting `compilerOptions` / `tasks` to the top level across U+00A0, a mid-file U+FEFF, VT, FF, U+2028 or U+3000 is not a subtraction on `tsconfig.json`, `.vscode/tasks.json`, `.jsonc` and `.json5` paths (the `.vscode/tasks.json` exact inverse is `remove-adds-content`), nor on a text that opens with `//` and U+3000 before `{`; a `gradle/libs.versions.toml` line delete still compares by lines.
- R5-3: 200 folders with `dK/.claude -> ..` stop with the named PlanError (or finish under 1 s); 70 folders with `dK/.claude -> ../shared` stop at `> 64 into shared`; links `.claude/nm -> ../node_modules` and `.claude/git -> ../.git` aren't followed.
- R5-4: a team group whose own `command` mentions the marker survives the strip; so do a shell-wrapped handler, `node <marker> trust` and the kit's handler with an extra `async` key; Task 5's Codex handler (also under `web/`) is stripped, one with a command appended isn't.
- R5-5: a planted remove deleting a workflow's `if: false` or a CODEOWNERS line (all three locations), or a line in any listed automation file, is `remove-protected`; one in `.github/hooks`, `.vscode/mcp.json`, `.vscode/settings.json`, the instructions, prompts, agents and skills files, `AGENTS.md` (root and nested) or `CLAUDE.md` is `remove-hook-host`. The kit's workflow at its manifest digest is deleted (another digest is `remove-protected`); the CODEOWNERS, AGENTS.md and CLAUDE.md blocks are emptied; a journal-created host left with whitespace is deleted, one with team text isn't; `update` still writes the CODEOWNERS block; `.github -> tools/github` is matched by real path.
- Follow-up (json-hook-strip `created`): with `created: []` a team's `"PostToolUse": [ ]` comes back byte for byte, and with `[['hooks', 'PostToolUse']]` a team's `"hooks": {}`; containers listed in `created` are removed (a whole `hooks` member, an event beside the team's); without `created` every emptied container goes, as before. `remove` allows the strip that keeps the team's list, and `loadJournal` round-trips `created` and refuses an empty pointer. `update` may merge the izzy-ds group into the team's empty list, and still not another hook. `init` then `remove` through `finalizePlan` gives such a team file back byte for byte.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/package.test.ts test/lifecycle/ownership.test.ts test/lifecycle/finalize.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the five modules**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/package.ts src/lifecycle/plan test/lifecycle
git commit -m "feat(lifecycle): enforce ownership classes and finalise plans"
```

### Task 3: The apply engine and `izzy-ds apply`

**Files:**
- Create: `src/lifecycle/plan/run.ts`, `src/lifecycle/plan/apply.ts`, `src/cli/commands/apply.ts`
- Modify: `src/lifecycle/plan/finalize.ts` (the plan-time run check below), `src/cli/program.ts` (one `register` line), `package.json` (`cross-spawn` 7.0.6; dev `@types/cross-spawn` 6.0.6), `.github/workflows/ci.yml` (the `node` job gets the Windows matrix below), `test/repo/hygiene.test.ts` (one `WRITE_ALLOWLIST` line for `src/lifecycle/plan/apply.ts`, Global Constraints)
- Test: `test/lifecycle/apply.test.ts`, `test/lifecycle/run.test.ts`, `test/repo/ci-matrix.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2 (including `kitVersion`, `finalizePlan`, `assertPlanAllowed`, `stagingDir`, `backupPath` and `pendingRecordPath`); `Compat`, `loadCompat`, `adapters`, `parseConfig`, `PackageManager` (Plan 0); `writeFileSafe`, `removeFileSafe`, `resolveInside` (Plan 0 Task 5); `packageRoot` (Plan 0 `src/core/package-root.ts`).
- Produces (Plans 4–6 import `PM_COMMANDS` and `PmCommands` from `src/lifecycle/plan/run.ts`):

```ts
// plan/run.ts
export type CommandRunner = (argv: string[], opts: { cwd: string }) => Promise<{ code: number; stderr: string }>;
export interface PmCommands {
  install: string[];        // after a package.json edit
  frozen: string[];         // CI install from the lockfile
  addDevExact: string[];    // exact-version dev install (Plan 4's tool install)
  dirFlag: '--prefix' | '--dir' | '--cwd';   // always placed right after the binary
}
export const PM_COMMANDS: Readonly<Record<PackageManager, PmCommands>>;
//                install            frozen                                 addDevExact                                    dirFlag
// npm            ['npm','install']  ['npm','ci']                           ['npm','install','--save-dev','--save-exact']  '--prefix'
// pnpm           ['pnpm','install'] ['pnpm','install','--frozen-lockfile'] ['pnpm','add','--save-dev','--save-exact']    '--dir'
// yarn-classic   ['yarn','install'] ['yarn','install','--frozen-lockfile'] ['yarn','add','--dev','--exact']               '--cwd'
// yarn-berry     ['yarn','install'] ['yarn','install','--immutable']       ['yarn','add','--dev','--exact']               '--cwd'
export function assertRunAllowed(argv: string[], compat: Compat, pm: PackageManager | null, packageDir: string, command?: LifecycleCommand): void;
  // throws OwnershipError with rule 'run-allowlist'; `command` (default 'init') only names the lifecycle command in the error
  // (finalizePlan and applyPlan pass theirs)
export function runPathArgs(argv: readonly string[]): string[];   // an allowed command's repo-path arguments (swift's package dir,
  // xcodebuild's project or workspace, tools fetch --root): applyPlan runs each through resolveInside before the command runs
export function createRunner(pkgRoot?: string): CommandRunner;   // pkgRoot default: Plan 0's packageRoot()
  // any program but izzy-ds is looked up on PATH outside the repo (relative entries and entries inside `cwd`, by spelling or
  // real path, are skipped), and the child gets that filtered PATH, so repo content can't plant a binary (Windows looks in
  // the working directory first). No program is resolved from inside the repo, but an install step runs the project's own
  // install scripts and package-manager config, as `npm install` would (review I-2)
export const defaultRunner: CommandRunner;                        // createRunner()
export function childEnv(env: NodeJS.ProcessEnv, dirs: readonly string[], platform?: NodeJS.Platform): NodeJS.ProcessEnv;
  // a command's environment: PATH = dirs (none inside the repo); on Windows also NoDefaultCurrentDirectoryInExePath=1, so
  // cmd.exe and the .cmd shims never look in the working directory (review M-3; the first windows-latest CI run verifies it)
export async function assertNoCommittedNodeModules(root: string, argv: readonly string[]): Promise<void>;
  // PlanError('run', "<path> is committed under node_modules[, as <n> other folders are], and every run step executes code
  // reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); izzy-ds won't run
  // <argv>; run the step yourself, or untrack it with <untrackCommand>[ (in <top>)], then delete <folder> and reinstall
  // your dependencies") while the shared check/git.ts trackedNodeModulesSync lists anything in its up-front refusal set
  // (`entries`), `izzy-ds build` included (round 2, I-2 and M-4; round 3 ruling): the root's outermost work tree (a root
  // that is a submodule counts its superproject; checked-out submodules, gitlinks git doesn't recurse into, embedded
  // repositories, each listed through its own repository; segments folded, so `node_moduleſ` counts), and, round 5 row 1,
  // each enclosing work tree no gitlink names (a main checkout around a linked worktree, an outer repository around an
  // untracked one), under each folder at or above the root. A gitlink whose folder holds no repository is refused as
  // "<path> is a submodule or embedded repository git can't list …; run the step yourself, check <path> out, or untrack it
  // with <command>" (plus the delete step when its path is in a node_modules folder). The way out is untrackCommand for
  // the first entry; <folder> is committedPath. Paths are top-relative when the root is its outermost top, else absolute,
  // and `(in <top>)` names where to run the command unless it runs anywhere (an enclosing tree's absolute `git -C`). Which
  // git runs is check/git.ts's findGit (round 5 row 2: Plan 3's PATH narrowing is gone). Outside a git work tree nothing
  // is tracked; git failing in one, or not found, is PlanError('run', "izzy-ds can't check for files committed under
  // node_modules (<git's error>); it won't run <argv>")

// plan/apply.ts
export const STAGING_DIR = '.izzy-ds/staging';
export interface ApplyOptions { runner?: CommandRunner; today?: () => string; pkgRoot?: string; confirmedDigest: string; consented: boolean; env?: NodeJS.ProcessEnv }
  // today: UTC YYYY-MM-DD for JournalEntry.appliedAt, default the UTC date now; pkgRoot: for the kitVersion check and the default runner
  // confirmedDigest (required, round 9, M-6): the digest of the plan the CLI showed; consented: the developer typed the answer or
  // passed --yes; env: for the per-user records (tests set XDG_CONFIG_HOME)
export interface ApplyResult {
  status: 'applied' | 'already-applied' | 'nothing-to-apply';
  applied: number; ran: string[][]; next: string[]; // no conflicts: a plan with any is refused (PR #21 review)
}
export class ApplyError extends Error {
  readonly stepIndex: number | null; readonly restored: string[]; readonly ran: string[][];
  constructor(message: string, detail: { stepIndex: number | null; restored: string[]; ran: string[][] });
}
export async function applyPlan(root: string, opts: ApplyOptions): Promise<ApplyResult>;
export async function beginTransaction(root: string, plan: Plan, env?: NodeJS.ProcessEnv): Promise<void>;   // exported for crash tests
export async function applyStepAt(root: string, plan: Plan, index: number, opts?: ApplyOptions): Promise<void>;
export async function rollbackPending(root: string, env?: NodeJS.ProcessEnv): Promise<string[]>;             // the restored paths
  // env (default process.env): for the per-user pending record, as ApplyOptions.env
```

- **The run allowlist.** Anything else is refused. Every element must match `^[A-Za-z0-9@._/:=,+-]+$`, so no argument can carry shell syntax, even where cross-spawn routes a Windows `.cmd` shim through `cmd.exe` with its own escaping.
  - **The dir pair.** In the two package-manager forms below, `(<dirFlag>, <packageDir>)` comes right after the binary (Yarn Berry accepts `--cwd` only as the very first argument, per `BaseCommand.ts` in yarnpkg/berry). It is required when the plan's `packageDir` isn't `.` and must equal it. When `packageDir` is `.`, it is optional and its dir must be `.`.
  - `[<pm binary>, (<dirFlag>, <packageDir>)?, …PM_COMMANDS[pm].install.slice(1)]` for the plan's package manager: Task 4's `installStep`.
  - `[<pm binary>, (<dirFlag>, <packageDir>)?, …PM_COMMANDS[pm].addDevExact.slice(1), …specs]`: Plan 4's tool install.
    - Every spec is `<name>@<version>`, where `<version>` equals `compat.tools[name]`. `izzy-ds` isn't a compat tool, so an adapter step that adds it is refused; Task 4's devDependency step is the only way izzy-ds is installed.
    - The binary must be the plan's `packageManager`, so a `pnpm` step in an npm repo is refused.
  - `['izzy-ds', 'build']`, and `['izzy-ds', 'tools', 'fetch', <platform>, ('--root', <relative dir>)?, ('--all')?]`. The second is Plan 6's step, which downloads into a per-user cache after checking size and SHA-256. `check` never downloads.
  - `['swift', 'package', '--package-path', <dir>, 'resolve']`: Plan 5's iOS tools-package resolve. `<dir>` is a relative POSIX path strictly under `.izzy-ds/ios/` (for example `.izzy-ds/ios/tools`), with no empty, `.` or `..` segment, and `resolveInside` must keep it inside the root.
  - `['xcodebuild', '-resolvePackageDependencies', '-project', <path>]` (exactly four elements) or `['xcodebuild', '-resolvePackageDependencies', '-workspace', <path>, '-scheme', <scheme>]` (exactly six): Plan 5's post-install package resolve (Task 10 step 5a). `<path>` is a repo-relative POSIX path that passes Plan 0's `isRepoPath` (so no `..`, no empty or `\` segment, not absolute), does not start with `-`, and ends in `.xcodeproj` for `-project` or `.xcworkspace` for `-workspace`. Any other flag or extra argument is refused.
    > **Correction (2026-12-15, review L04, L05 of Plan 5 Task 10).** `xcodebuild` takes a workspace only with a scheme
    > (Xcode 27.0 exits 64: "If you specify a workspace then you must also specify a scheme"), so the workspace form carries
    > `-scheme <scheme>` and the four-element workspace form is refused. `<scheme>` is a typed operand: not empty, no leading
    > `-`. Neither `<path>` nor `<scheme>` may hold a character a reader can't see or tell from a space (Unicode Cc, Cf, Co,
    > Cs, Cn, Zl, Zp, every Zs but U+0020, and the other default-ignorable code points); the refusal names the code point.
    > The plan's preview shows each run argument the allowlist's character set covers as it is and any other as one
    > shell word (`shellWord`), so `My App.xcodeproj` reads as one argument.
  - `['npx', 'impeccable@<compat.tools.impeccable>', 'install', '-y', '--providers=<p>', '--scope=project']`, where `<p>` is a comma list of distinct values from `claude`, `codex` and `cursor`. `npx` ships with Node whatever the package manager.
- **The plan-time check.** This task adds one call to `finalizePlan` (Task 2): every kept `run` step goes through `assertRunAllowed(step.command, await loadCompat(), draft.packageManager ?? null, draft.packageDir ?? '.')`. So a bad step, an adapter's included, fails when the plan is made, before it reaches `plan.json` or the diff. `applyPlan` repeats the check (Step 3.2).
- **`set-platform-config` at apply time** (defensive: no Plan 3 command leaves one in a plan, see Task 1):
  1. Apply `mergePlatformPatch` to the current config text.
  2. Parse the result with Plan 0 `parseConfig`.
  3. Validate `platforms.<p>.options` with the `optionsSchema` of `p`'s adapter in Plan 0's `adapters` array. A missing adapter or an invalid option throws `ApplyError` naming the field.
  4. Journal it like any edit to the file: `{ path: '.izzy-ds/config.json', before, after }`.
- **A pending transaction found only in repo content is never trusted** (fix-round ruling C1 on Task 2). A committed or planted `.izzy-ds/journal.json` must not be able to steer a rollback.
  - `beginTransaction` also records the transaction (`id`, `startedAt`, `backups`) per user, in Task 2's `pendingRecordPath()`, which sits beside Task 17's trust file and is keyed by `realpath(root)`. Success and rollback remove that record. The file lives outside the repo: the folder comes from Task 2's `ensureUserStateDir()` (0700, owned by the user, else `PlanError('user-dir')`), and the file is written with `writeFileSafe(dir, 'pending.json', …)`.
  - A journal `pending` with no matching per-user record (same repo realpath and plan id) is reported, never rolled back or resumed. `applyPlan` and `rollbackPending` throw `PlanError('pending')`, which says that the transaction wasn't started on this machine, names `.izzy-ds/journal.json`, and changes nothing.
  - Backups go only to Task 2's `backupPath(plan.digest, path)`. `loadJournal` refuses any other backup value, any backup key that classifies as `state`, and ids or digests that aren't `sha256:<64 hex>`.
- **`createRunner(pkgRoot)`** spawns through `cross-spawn` with no `shell` option, inheriting stdout and piping stderr. It runs `izzy-ds` as `process.execPath <pkgRoot>/dist/cli/index.js …`, never through PATH or npx. `defaultRunner` is `createRunner()`, so `pkgRoot` is Plan 0's `packageRoot()`. Paths are converted with `path.join` for the OS at spawn time only, and everything stored stays POSIX.
- **This repo's CI on Windows.** The `node` job in `.github/workflows/ci.yml` gets `runs-on: ${{ matrix.os }}` and `strategy.matrix.include` of `{ os: ubuntu-latest, test: 'npm test' }` and `{ os: windows-latest, test: 'npx vitest run test/core test/lifecycle test/cli' }`. Its test step runs `${{ matrix.test }}`; typecheck and build run on both. The first `windows-latest` run is also what verifies the runner's Windows behaviour: cross-spawn's escaping of an absolute `.cmd` path through `cmd.exe`, and `NoDefaultCurrentDirectoryInExePath=1` in the child's environment (review M-3). The Windows leg does run `test/core`, so Plan 0's symlink tests in `test/core/safe-fs.test.ts`, and any other plan's symlink test there, are skipped on it with `it.skipIf(process.platform === 'win32')`. Plan 3's own tests follow the same rule (after Step 4). Plans 4 and 5's POSIX-signal tests sit under `test/adapters`, which the Windows leg doesn't run.

- [ ] **Step 1: Write the failing tests**

`run.test.ts`:
- `PM_COMMANDS` deep-equals the table above.
- Each allowlist form passes for its package manager and `packageDir`. Examples:
  - `['npm','install']` with `pm: 'npm'` and `packageDir: '.'`, and `['npm','--prefix','web','install']` with `packageDir: 'web'`
  - `['npm','--prefix','site','install','--save-dev','--save-exact','stylelint@17.16.0']` with `pm: 'npm'` and `packageDir: 'site'`
  - `['pnpm','--dir','site','add','--save-dev','--save-exact','stylelint@17.16.0']` with `pm: 'pnpm'` and `packageDir: 'site'`
  - `['yarn','--cwd','site','add','--dev','--exact','stylelint@17.16.0']` with `pm: 'yarn-berry'` and `packageDir: 'site'`
  - `['izzy-ds','tools','fetch','android','--all']`
  - `['swift','package','--package-path','.izzy-ds/ios/tools','resolve']`
  - `['xcodebuild','-resolvePackageDependencies','-project','ios/App.xcodeproj']` and `['xcodebuild','-resolvePackageDependencies','-workspace','ios/App.xcworkspace','-scheme','App']`
- Each of these is refused:
  - `impeccable@4.6.0` while compat says 4.7.0
  - `['sh','-c','x']`
  - `['npm','install','--foo']`
  - `stylelint@^17.16.0`
  - `--prefix ../x`
  - the npm add form with `` `izzy-ds@${kitVersion()}` ``, which adapters never install
  - the npm add form with `--prefix site` while `packageDir` is `web`, and with no dir pair while `packageDir` is `web`
  - the pnpm form with `pm: 'npm'`
  - `['izzy-ds','tools','fetch','android','--root','../x']`
  - the swift resolve with `--package-path` `../x`, `Sources/tools`, `.izzy-ds/ios`, or `.izzy-ds/ios/../../x`
  - the xcodebuild resolve with `-project` `/abs/App.xcodeproj` (absolute), `../App.xcodeproj`, `-App.xcodeproj` (leading `-`) or `ios/App.xcworkspace` (wrong extension for `-project`); with `-workspace` `ios/App.xcodeproj`; the workspace without `-scheme <scheme>` (review L04); with an extra trailing argument (`['xcodebuild','-resolvePackageDependencies','-project','ios/App.xcodeproj','-skipPackagePluginValidation']`); and `['xcodebuild','build','-project','ios/App.xcodeproj']`
  - an argument containing `&` or a space
  - `--providers=claude,claude`
- `finalizePlan` throws `OwnershipError` with rule `run-allowlist` for a `run` step `['sh','-c','x']`, and for `['pnpm','install']` in a draft whose `packageManager` is `npm`. Neither reaches `plan.json`.

`ci-matrix.test.ts`: the parsed `.github/workflows/ci.yml` `node` job has `runs-on: ${{ matrix.os }}`, its `strategy.matrix.include` deep-equals the two entries in "This repo's CI on Windows" above, and its test step runs `${{ matrix.test }}`.

`apply.test.ts` builds plans with `finalizePlan` in temp repos and uses a fake runner:
- `applies every step kind in order`. Afterwards:
  - the journal has one entry whose `edits` equal the integrate steps (including `reverse`), plus matching `runs`, `created` and `deleted`
  - `manifest.files` holds the digest and `source` of every kit `create`, and `manifest.blocks` holds every managed block
  - `plan.json`, `plan.diff` and the staging dir are gone
- A second `applyPlan` returns `'nothing-to-apply'`. Re-writing the same plan and applying it returns `'already-applied'`, with the tree and the journal length unchanged.
- `refuses a stale plan` (Review Focus 2). Edit a touched file after `writePlan`. `applyPlan` throws `PlanError` `'stale'` naming the file, and `readTree` is unchanged apart from that edit.
- `refuses a plan made by another izzy-ds version`: a plan written with `kitVersion: '9.9.9'` (a test input) is refused with `PlanError('invalid')`, and the message names `9.9.9` and `kitVersion()`.
- With no `plan.json` and no pending transaction, `applyPlan` returns `'nothing-to-apply'`. With no `plan.json` and a pending transaction, it throws `PlanError('missing')` naming `izzy-ds apply --rollback`.
- `created` records a managed block's host that was absent at plan time: applying a plan whose only step is a `managed-block` on an absent `CLAUDE.md` gives a journal entry with `CLAUDE.md` in `created`, and a block on an existing `AGENTS.md` doesn't.
- `appliedAt` is `opts.today()`.
- `rolls back on failure`. The runner returns `code: 1` at step 3:
  - `ApplyError.stepIndex` is `2`
  - steps 1–2's files are restored byte-identical, and the files they created are removed
  - `journal.pending` is `null`
  - `ran` lists the commands that ran
- `resumes after a crash` (Review Focus 1). Call `beginTransaction`, `applyStepAt(0)` and `applyStepAt(1)` without recording any step as done, which simulates a kill between the writes and the journal save. After `applyPlan`, `AGENTS.md` holds exactly one `izzy-ds:begin izzy-ds` line, and the journal has one entry. The same holds for a plan with a `create` of `.izzy-ds/config.json` followed by an `integrate` on it, killed after the create.
- `rollbackPending` restores the backups and clears `pending`.
- A journal `pending` with no per-user record (a committed journal; `XDG_CONFIG_HOME` points at an empty temp dir) is reported and not rolled back: `applyPlan` and `rollbackPending` throw `PlanError('pending')`, and `readTree` is unchanged. Every test that crashes and resumes sets `XDG_CONFIG_HOME` to a temp dir, so the per-user record never touches the real profile.
- A `set-platform-config` for `web`, with `stubAdapter('web')` registered, merges into config.json and is journaled. Options `{ "x": 1 }`, which the stub's strict schema rejects, throw `ApplyError` naming `platforms.web.options`, and config.json is unchanged.
- `defaultRunner` runs `['npx','--version']` with exit code 0. `createRunner(pkgRoot)` runs `['izzy-ds','build']` with exit code 0, where `pkgRoot` is a temp package root whose `dist/cli/index.js` is a test-input script that checks `process.argv` ends with `build` and exits 0. This test runs on the `windows-latest` CI leg too, where `npx` resolves to `npx.cmd`.
- `applyCommand` with `fakeIO` prints the `next` lines and returns 0. It returns 2 for a stale plan, and 0 with `--rollback`.
- A home `init` over a foreign `tokens-dist/registry.json` (a test input): the plan lists the conflict, and `applyPlan` throws `PlanError('conflicts')` before writing anything; nothing is written or rolled back, and no command runs. `applyCommand` on a plan with a conflict and a step that needs consent returns 2 without calling `confirm`.
- With `process.umask(0o002)`, a full plan → apply cycle succeeds, and the plan record and the pending record are each 0600 (skipped on Windows).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/apply.test.ts test/lifecycle/run.test.ts test/repo/ci-matrix.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `applyPlan`**

0. **One apply per repo at a time** (review I-4). `applyPlan`, `rollbackPending` (and the exported `beginTransaction` and `applyStepAt`) hold the repo's apply lock (`withApplyLock`, keyed by the repo's real path in the per-user folder) for their whole run, taken before anything is read. Another process holding it is `PlanError('locked')` at once; a lock whose process is gone is taken over, and age never makes one stale. The staging folder is removed only once the lock is held. `finalizePlan` refuses while a live apply holds the lock.
1. `readPlan`, then Task 2's `assertPlanMadeHere(root, plan, opts.env)` (round 8, R7-4): a plan.json this machine's user didn't make (committed, planted, or edited with its digest recomputed) is `PlanError('tampered')`, `plan.json was not made by izzy-ds on this machine; re-run the command`. Then `assertConfirmedPlan(plan, opts.confirmedDigest)`, which is required (round 9, M-6): without it `applyPlan` refuses, and a plan swapped after the prompt is refused. Before writing anything, `applyPlan` re-derives consent itself: `applyConfirmation(root, plan, { isTTY: false, yes: opts.consented }, opts.env)` must be `{ kind: 'none' }`, otherwise it throws `PlanError('invalid')` with the confirmation's message, so a caller that skipped the prompt can't apply a plan that needs it.
   - `applyCommand` (and Task 16's confirmation) reads the plan, runs these checks, asks through `applyConfirmation(root, plan, …)` (the mark re-derived from the disk, not trusted from plan.json) and `ConfirmDeps`, and passes the digest it confirmed as `confirmedDigest`. Every planning command (Tasks 9, 12-16) calls `recordPlan(root, plan)` right before `writePlan` (round 8b).
   - A `missing` plan returns `{ status: 'nothing-to-apply', applied: 0, conflicts: [], ran: [], next: [] }` when no transaction is pending, and throws `PlanError('missing')` (`plan.json is gone while an apply is pending; run izzy-ds apply --rollback`) when one is.
   - If `plan.kitVersion !== kitVersion(opts.pkgRoot)`, throw `PlanError('invalid')`. With no `opts.runner`, the runner is `createRunner(opts.pkgRoot)`.
   - A plan that lists conflicts is never partly applied: `applyPlan` refuses it before writing anything with `PlanError('conflicts', 'the plan lists <n> conflict(s); resolve them and plan again')`, and `applyCommand` refuses it with exit 2 without asking for consent. (Without this, a home `init` over a foreign `tokens-dist/registry.json` lists the conflict at plan time but fails mid-apply, once the config it creates makes the per-write check read the registry.)
   - If a journal entry has `id === plan.digest`, return `'already-applied'` while every path the plan based still holds what that apply left (the entry's `left`: each `plan.base` path's sha256 after the apply, or null); otherwise refuse with `PlanError('stale')` and `plan again` (PR #21 review: the journal names each apply once, and planning again gives a new digest).
   - If a pending transaction has a different id, throw `PlanError('pending')`.
2. Re-run Task 2's `assertPlanAllowed(root, plan.command, plan.steps, journal)` (the same per-step walk `finalizePlan` uses, never a second one, so the two can't drift) and `assertRunAllowed` (with `plan.packageManager` and `plan.packageDir`) on every step, as defence in depth.
   - **Run steps execute repo code** (review I-2, the tool-trust ruling). An install runs the project's install scripts and package-manager config (`.npmrc`, `.pnpmfile.cjs`, `.yarnrc.yml`), as `npm install` would; these are trusted like the project's own build, and the plan diff lists every command. Content committed under `node_modules` is not trusted: before anything is written, `assertNoCommittedNodeModules` refuses every run step, `izzy-ds build` included, while git tracks any path with a `node_modules` segment anywhere in the repo (round 2, I-2: npm and Node walk ancestor folders, so a committed root `node_modules/.bin/husky` reaches a `web` packageDir; round 3: every run step executes code reached through the project's `node_modules`). The refusal (`PlanError('run')`) names the first tracked path, how many other folders are committed, and the way out: running the step by hand, or untracking the folder with the shared `untrackCommand` (round 4, row 4), then deleting it and reinstalling (round 5, row 5). Round 4, row 2: the listing is the shared `trackedNodeModulesSync` (`src/check/git.ts`), so a submodule whose `.gitmodules` entry was dropped, an embedded repository, and a superproject above an izzy-ds root that is a submodule all count, and a gitlink it can't list is refused; round 5, row 1: so does an enclosing work tree no gitlink names (X4, X5). The confirmation `applyCommand` shows for a plan with run steps adds `this plan runs <commands>; they execute this project's install scripts and package-manager config (.npmrc, .pnpmfile.cjs, .yarnrc.yml)`. Residual: outside a git work tree (a zip download) nothing counts as committed.
3. Check `base`. Without a pending transaction, every current digest must equal `base`, else throw `PlanError('stale')`. When resuming, a path that differs from `base` must equal the result of one of the steps on that path (a path two steps touch may hold the first one's result).
4. `beginTransaction` copies every touched existing file to `backupPath(plan.digest, path)` (under `stagingDir(plan.digest)`, Task 2) with `writeFileSafe`, records each copy (or `null` for an absent file) in `pending.backups`, and writes the per-user pending record. It also stages the manifest at `backupPath(plan.digest, '.izzy-ds/manifest.json')`, a state path no backup key can be, with its digest in the per-user record (review M-1), and records the folders the plan's paths need that don't exist yet (review M-2). Restores use `writeFileSafe` and removals `removeFileSafe`; only removing the `stagingDir(plan.digest)` directory itself uses `fs.rm`, after `resolveInside` (the `WRITE_ALLOWLIST` line).
5. For each step not in `pending.done`, run `applyStepAt`, then save `done`.
   - A file step whose target already holds its result counts as done.
   - `run` steps re-run on resume, which is safe because only idempotent installs are allowed.
   - An `integrate` with `after === ''` removes the file through `removeFileSafe`.
   - Right before each write and each run, the step goes through `assertPlanAllowed(root, command, [step], journal, links)` again, with its folder resolved as it is at that moment (the Note for Task 3): a symlinked folder swapped in after the plan check, a kit folder that became a link (rule `kit-through-link`, review I-1) and a protected name linked in are refused there (best effort against a change made during the run: design §9.6). The link map (`readAgentLinks`) is read again after every run step, since a command can make a link (review M-4).
6. On error, restore the backups for the file steps already done, clear `pending`, and throw `ApplyError`.
   - Every copy is checked against its per-user digest first; then each path is restored on its own (review I-3). `startTransaction` records each touched path's folder (its real repo path NFC-normalised, never folded, and its device and inode when it exists: round 3, row 1, a sameness check never folds) and the kit-owned creates in the per-user record; a path whose folder now differs (a link a run step swapped in, a sibling whose name only folds equal), or a kit path `kitPathTrusted` refuses, is not restored and goes to `left` with the link named, and `pending` is kept; a file the apply created is never deleted through a changed folder (round 2, I-1). Every path the record has is accounted for: one that can't be put back, a created file whose folder leads out of the repo included, goes to `left` with the reason (round 3, row 6).
   - Round 4, row 1: `apply` and `--rollback` first require every state file izzy-ds reads under `.izzy-ds` (`journal.json`, `manifest.json`, `plan.json`, `plan.diff`) to be a regular file or absent (lstat), else `PlanError('ownership', '<path> is <a link to …>; restore it, then run izzy-ds apply --rollback')`, changing nothing; a staging copy (and the manifest's copy) is lstat-ed the same way before it is read.
   - Round 4, row 3: for a path whose folder the apply creates, `startTransaction` records the lstat identity (dev, ino, link or not) of every existing segment of its folder path, and each folder a step creates is recorded right after that step. At restore every segment must match, and a created segment is never a link; otherwise the path goes to `left`.
   - Round 5, row 3 and the ruling on its open case: every folder a file step needs that is missing is made by Plan 0's `mkdirSafe` (Plan 3 adds it to `src/core/safe-fs.ts`: one level, writeFileSafe's checks, returns `{ dev, ino }`), one level at a time, and its identity is saved in the per-user record (the trusted copy of the transaction; segments live there) before the next level or the file goes in (`makeFolders`, from `writeStep`, so `applyStepAt` does it too). A run killed between a mkdir and its record leaves an empty folder with nothing written in it and no identity. Such a folder (one in `folders` with no identity) is taken as the apply's own only while it is empty, when a step needs it; one that holds anything, or is a link, gets nothing written into it (`<rel> wasn't there when the apply began, and izzy-ds has no record of making it; it holds files izzy-ds never wrote, so izzy-ds writes nothing into it`). A restore never deletes into one, and a rollback lists any still there after its debris sweep as left (`<rel>: it wasn't there when the apply began, and izzy-ds has no record of making it; it holds files izzy-ds never wrote, so izzy-ds deleted nothing in it`); an empty one is removed (`rmdir` removes only an empty folder). The resume-time note of round 5 is gone: a written file's folder is always recorded first. The `left` reason names a recorded folder the apply made as `its folder <rel> isn't the one the apply created`, and one that existed as `… isn't the one that was there when the apply began`.
   - Round 5, row 4: each of these guards has a test that fails without it: the folder recorded as it is made (X2, X3, and the existing rollback tests), the unrecorded-folder rules (a kill between the mkdir and its record, a team folder swapped in, then `--rollback`; a resume over that folder once something is in it; the folder a resume takes recorded), `mkdirSafe`'s leaf-link and parent re-checks; the begin-time segments (since folders are recorded as they are made, their removal changes only the reason a swap is left, as a second line); the `manifest.json`, `plan.diff` and `journal.json` checks in `assertStateFilesReal`; the staging copy and staged manifest checks; and the "rolling back finished" message, asserted whole.
   - Round 6: (row 1) before a step writes or deletes a path, `checkFolders` compares each folder on it that the record names (a begin-time segment, a folder the apply made, and the path's own folder from `real`) with its lstat dev, ino and link-ness now; a mismatch refuses the step with `its folder <rel> isn't the one the apply created` (or `… that was there when the apply began`) `; izzy-ds writes nothing into it`, and nothing is written. (Row 2) a folder is known by its identity: one whose dev and ino match a recorded segment is that segment, whatever its spelling (a case-insensitive or normalising disk), in `checkFolders`, the restore, the debris sweep and the left list; a created path's folder is compared by identity, not by its spelled real path. (Row 3) the debris sweep removes only a created folder whose recorded identity it still is; one that is now another folder, or has no record, stays and is listed as left (`<rel>: it isn't the folder the apply created, so izzy-ds left it as it is`, or `<rel>: it wasn't there when the apply began, and izzy-ds has no record of making it, …`). So that no folder of the apply's own is ever at its name unrecorded, `mkdirSafe`'s `placing` makes it under a temporary name, the record saves its identity, and only then is it renamed into place; a run stopped before the rename leaves an empty temp folder, which the debris sweep removes by its name, and a folder at a planned name with no record is never taken as the apply's own, empty or not. (Row 4) the kill sweep counts a point only where the run stopped, and checks the count is 2 × calls − the calls that reject; it compares folders too, and lists temp folders as debris. (Row 5) the run-step refusal composes its way out with check/git.ts `untrackWayOut`.
   - Round 7: (row 1) a recorded folder identity carries its birth time (`birthtimeNs`; compared whenever both sides know it, since Linux gives a folder made right after another is removed that one's inode), a folder the apply makes is recorded `placed: false` under its temp name and marked placed once every level of the path is in place (one record write per path), and an unplaced record is the apply's only when the birth time proves it; otherwise `its folder <rel> isn't one izzy-ds placed there`, and the left list says `<rel>: izzy-ds never placed it there, …`. The content guard, which holds on any file system: the record keeps the digest of every file a step leaves at each path absent at begin (`written`), and the restore deletes a file there only when it still holds one of them; otherwise `<path>: it isn't the file the apply wrote`. (Row 2) two paths are aliases only when they fold to the same path (same segment count, `fold` equal) and name the same placed folder, never a link. (Row 3) `mkdirSafe`'s known limit is documented (an empty folder made between its last lstat and the rename is replaced; never one holding anything). (Row 4) the apply's temp files and temp folders in the plan's folders are named `tempNameFor(transaction, kind, path)`, and the debris sweep removes exactly those names; `.izzy-ds` keeps its pattern sweep, being izzy-ds's own folder. (Row 5) the in-process rollback re-reads the per-user record first. (Row 6) the delete refusal reads `izzy-ds deletes nothing in it`. (Row 7) a folder that was there when the apply began and is gone at a resume refuses the step (`… (it's gone)`); it is never made again.
   - Round 8: (row 1) birth time is compared only to prove a record of a folder the apply itself made (`placed: false`), never for a begin-time segment, a placed folder or `real`, which keep dev, ino and link-ness: an older mtime (`touch`, `rsync -a`, `cp -p`, `tar -x`) moves an APFS birth time back, and overlayfs copy-up changes it without the inode. (Row 2, design §9.6) a rollback after a stop (`--rollback`, or an apply finishing an interrupted rollback) reverts a journaled file only when it holds a state the apply itself left it in: the record's `results` (replacing round 7's `written`) holds, per path, its digest at begin, after each step, and after each run step that finished (recorded once the command exits 0), and for the manifest the one the apply saves (recorded before the save). Otherwise the file is a conflict: it is kept as it is, and the rollback finishes the rest, clears `pending` and the record, and throws `ApplyError` listing each as `<path>: changed since the apply stopped; izzy-ds kept your version. The version from before the apply is <staging copy>`, then `Delete <staging folder> once you no longer need it.`; the staging folder gets a `kept.txt` note and stays until the team deletes it; an apply of the same plan refuses while it is there (`<staging folder> holds the versions from before an earlier apply of this plan, which a rollback kept; delete it once you no longer need them, then apply again`), so they are never written over. An in-process rollback, which saw every write, reverts as before. (Row 3) each level's placed mark is written right after its own rename, and on a file system without birth time a rollback removes an unplaced folder whose dev and ino match its record only when it is empty (the bound of `mkdirSafe`'s limit); one holding anything is left and listed, and a file at the planned path in it is listed too (`its folder <rel> isn't one izzy-ds placed there`): the apply writes nothing into a folder before marking it placed. (Row 4) a resume marks a level its birth time proves as placed. (Row 5) the content guard's known limit is documented: a team file holding exactly the bytes the apply wrote, at a path the apply created, is taken for the apply's own (HB1 pins it). (Row 6) the temp names in `.izzy-ds` are derived with `tempNameFor` (now in `paths.ts`) too: the journal's and the manifest's from the transaction (`saveJournal` and `saveManifest` take them), plan.json's and plan.diff's from the plan digest (`writePlan`). `sweepState` removes them by exact name for the transaction it handles and for every staging folder it removes, and a writePlan of the same plan replaces its own leftover; no pattern sweep remains.
   - Round 8b: every planning run (Tasks 9, 12–16) calls `recordPlan` before `writePlan`, and `sweepState` also removes the four derived temp names of every digest recorded for this user and repo (Task 2's `plansMadeHere`, at most 20; read only, and none from a record or per-user folder that isn't the user's own). So a planning run stopped part way through writing plan.json or plan.diff, for a plan never applied, leaves a temp file that the next apply of any plan, or `--rollback`, removes; a team file named like a temp file but not derived from a recorded digest stays.
   - Round 9: (row 1) a folder the apply placed (`placed: true`) is another folder when its known birth time is later than the recorded one: Linux gives a folder made after the placed one is removed that one's inode, with a later birth time, and a resume never writes into it; APFS only moves a birth time back and overlayfs never copies up a folder the apply made. On a file system with no birth time this is a documented limit: such a team folder can't be told apart, and a resume writes the plan's files into it. (Row 2) after a stop, the rollback decides each path's outcome from its bytes before it checks any folder: nothing to do (it holds its bytes from before the apply, or the file the apply created is gone), a conflict (it holds no state the apply left it in), or a revert or delete, which alone is refused when it would go through a folder that isn't the recorded one. Each refusal, and each folder `foldersLeft` lists, named a folder to move away (`move <folder> away, then run izzy-ds apply --rollback`). Round 10 replaced this: a folder that is gone, or was made again, can't be moved away into a finished rollback, so after a stop the rollback no longer refuses because of where a path leads. (Row 3) a run step's results are recorded once its command exits, whatever its exit code, before the step fails. (Row 4) the documented limit: while a run step runs, izzy-ds can't tell its writes from the team's, so a change made meanwhile counts as the run step's and a rollback reverts it; the plan diff prints `# don't edit files while it runs: izzy-ds counts every change made meanwhile as the command's` under each run step. (Row 5) after a stop, a team edit to a file the plan created is a conflict: the file stays, listed as `<path>: changed since the apply stopped; izzy-ds kept your version (the apply had created it)`, and the rollback finishes the rest; with no conflict holding a version from before the apply, staging isn't kept. (Row 6) Task 4's `.gitignore` block lists `.izzy-ds/.izzy-tmp-*`.
   - Round 10: (row 1) after a stop, `--rollback`, and an `apply` that finishes an interrupted rollback, always finish in one run. A decided revert, restore or delete that would go through a folder that isn't the recorded one (gone, swapped, made again, a link, or resolving elsewhere: out of the repo, or into `.git`, `node_modules` or izzy-ds's state), or a path that is now a folder or a link, touches nothing there: the path is kept, like a conflict, and the rollback finishes the rest. So is each folder `foldersLeft` lists. The rollback then throws `ApplyError` with `the rollback finished, but izzy-ds kept what it couldn't safely undo: ` and one entry per kept path, `<path>: <reason>; izzy-ds left it as it is`, plus `. The version from before the apply is <staging copy>` when it has one (reasons include `its folder <rel> is gone`, `its folder <rel> isn't the one that was there when the apply began`, `it now resolves to <real>, not to the folder it was in when the apply began`, `it is now a folder` and `it is now a link`); a list of team edits only keeps round 8's `izzy-ds kept files that changed since the apply stopped: `. Whenever a kept path has a copy, the staging folder stays, marked kept. The in-process rollback, which saw every write, still lists what it couldn't put back as `left` (`… but couldn't restore <path>: <reason>; …`), and its way out is now only `run izzy-ds apply --rollback`, which always finishes. A resume that can't read a journaled path as a file refuses with `<path> changed while the apply was interrupted (<reason>); run izzy-ds apply --rollback, then plan again`; a resume step refused because a begin-time folder is gone says `its folder <rel> is gone; izzy-ds writes nothing into it`. The refusals left after a stop are the ones before anything is touched, each naming a way out a test follows to a finished rollback: a state path (`.izzy-ds`, the journal, the manifest, `plan.json`, `plan.diff`, a staged copy) that isn't a real folder or a regular file (`restore it`); a journal that doesn't parse (now `…; restore it, then run izzy-ds apply --rollback`); a transaction not started on this machine (now `… set "pending" to null in .izzy-ds/journal.json by hand`, since the schema needs the key); the journal's backups changed (`restore them by hand`); a staging folder that is a link or not a folder (`remove the link` / now `remove it, then re-run`); a staged copy, or the manifest's, that isn't what izzy-ds staged (now `restore <path> by hand to its version from before the apply, then run izzy-ds apply --rollback`: the file put back with that digest stands for its copy, so this way out finishes); and the per-user folder, record and lock refusals of `user-dir.ts`. (Row 2) known limit (5) below, documented rather than fixed. (Row 3) `samePlaced` in the case-fold alias branch has a test on ext4 with birth time; the other three untested branches (the outermost-folders filter, `and fix the rest`, the first link a spelling refusal named) went with the way-out text. The five known limits: (1) identical bytes; (2) an empty folder in the rename instant; (3) a placed folder's inode reused on a file system with no birth time; (4) edits made while a run step runs; (5) a re-made begin-time folder whose inode is reused. Each is spelled out in the Global Constraints (the `apply.ts` WRITE_ALLOWLIST line).
   - Round 11: (row 1) a resume needs every staged copy, the manifest's too, present and holding the digest recorded per user, before it writes anything: otherwise a failure after it could no longer be undone. It refuses with `<copy> doesn't hold the copy izzy-ds made of <path> before applying` (or `izzy-ds has no copy of <path> from before the apply`) `; izzy-ds resumes an apply only while it can still undo it, so it changed nothing; run izzy-ds apply --rollback`, and that rollback finishes, since each file a step still to run would change holds its old bytes. A rollback keeps round 10's rule: a file that holds its version from before the apply needs no copy, so the way out of a rollback's own copy refusal is the file put back by hand; a record with no copy of a file that existed (`izzy-ds has no copy of <path> …`) now takes that way out too, and is never deleted as a file the apply created. Round 10's ways out for a broken staging folder (`remove the link, then re-run`, `remove it, then re-run`), followed from a resume, now reach this refusal and then a finished rollback. (Row 2) before an apply, a resume or a `--rollback` writes anything, the apply lock included, everything it will write to or remove must belong to the user running it: the per-user folder with every record and lock in it, `.izzy-ds` with everything in it, and each folder the apply created for a journaled path (the per-user record's `folders`; while that record is unreadable because the per-user folder is another user's, the folders on the way to each path the journal's `pending` lists). A killed `sudo izzy-ds apply` leaves them root's. Otherwise the run refuses: `<entries> are owned by another user (uid N), as a run under sudo leaves them; izzy-ds changes only what you own: make them yours (sudo chown -R <uid> <folder> <folder> …), then run the command again`, each folder a shell word, one command for all of them. (Row 3) a rollback writes its full kept list (every item, its reason and its copy, created-file conflicts and kept folders included) into the per-user record before it clears the journal, then writes `kept.txt` (which now lists every kept item too) when a kept path has a copy, clears `pending`, sweeps, and drops the record last. A stop anywhere in that clean-up leaves the marked record: the next `--rollback` finishes the clean-up without restoring anything again and reports the recorded list, and `apply` refuses before any write with `the rollback of the apply <id> stopped before it finished; run izzy-ds apply --rollback` once the journal's `pending` is cleared; between the mark and clearing the journal, `pending` is still marked rolling back, so `apply` finishes the rollback itself and reports the list (round 12, row 6, corrected this text). A fresh transaction never starts over that record. After the record is dropped the rollback is over, and a kept staging folder holds `kept.txt`. (Row 4) when izzy-ds runs as root, or `SUDO_UID` is set, a path another user owns is refused with a way to run izzy-ds as its owner: under sudo (`SUDO_UID` set) `izzy-ds is running as root (under sudo?) but <path> belongs to uid <n>; run izzy-ds as that user, without sudo`, and as root without `SUDO_UID` (a container or a CI job over a checkout another uid owns) `izzy-ds is running as root but <path> belongs to uid <n>; run izzy-ds as uid <n> with HOME set (in a container: docker run --user <n>, or the job's user setting), so the files it writes stay that user's`; never a chown of a user's files to root; this applies to the pre-check, `ensureUserStateDir` and `checkUserStateFile`. Root with root-owned state (a CI container) is unaffected. (Row 6) an inner refusal that already ends with `run izzy-ds apply --rollback` isn't followed by it again. The five known limits are unchanged.
   - Round 12: (row 1) a transaction belongs to the uid that began it: the journal's `pending` records `uid`, and, for root under sudo, the `sudoUid` it came from. Before an apply, a resume or a `--rollback` writes anything (the lock included), a run by another uid that finds that transaction pending is refused, naming how its owner finishes it: `… that root began; izzy-ds finishes a transaction only as the uid that began it, so nothing was changed: run sudo izzy-ds apply --rollback` (when this run came through sudo, or is the user root's run came from), or `… run izzy-ds apply --rollback as uid <n>`; such a run never names a chown. The owner may finish it, a rollback or a resume, while the journal holds it (round 13, row 2, corrected this text: round 12's rule (a) refused root's own transaction once only its per-user record held it): as root, that skips the two checks below, and each file or folder root writes or restores for it in the repo is `lchown`ed to the owner of the folder that holds it (round 13, row 5, corrected this text: what root wrote in `.izzy-ds`, its staging copies and kept folder, stayed root's). Otherwise (nothing pending, or the pending transaction is the current uid's) root never starts work in a repo whose top folder or `.izzy-ds` belongs to another uid: planning (`finalizePlan`), apply and `--rollback` refuse before writing with row 4's message (under sudo, `run izzy-ds as that user, without sudo`; without it, `run izzy-ds as uid <n> with HOME set …`), and anyone else gets round 11's ownership pre-check, whose chown is named only then. Linux's default sudo resets HOME to /root, so a sudo run keeps its records in root's folder (round 13, row 1, corrected this text: with HOME kept, macOS's default, the way out `run sudo izzy-ds apply --rollback` reached the user's per-user folder, and row 4's `without sudo` sent the user back, a loop; and a transaction root began in a container named a way out the host couldn't follow). (Row 2) after a stop, `--rollback` never refuses over a copy, missing or changed (a link, a FIFO, other bytes, or no copy recorded): it decides each path from its file first. One that holds its version from before the apply needs nothing; one holding no state the apply left it in is the team's, a conflict kept as it is (`<path>: changed since the apply stopped; izzy-ds kept your version. Its copy from before the apply is gone`); one holding a state the apply left it in is kept as it is and listed with the reason (`its copy from before the apply is gone`, `… changed`, or `izzy-ds made no copy of it before the apply`), and the rollback finishes. The manifest is decided the same way. In the process that applied, such a path goes to the `left` list, and `--rollback` then finishes it. The ways out `restore <path> by hand to its version from before the apply, then run izzy-ds apply --rollback` (a copy edited, gone, a link or a FIFO; the manifest's; a null copy) are gone, and with them the only inner refusals that named `--rollback`, so round 11, row 6's guard against naming it twice is gone too. A resume still needs every copy (round 11, row 1), and a copy that is a link or not a regular file is never read through. (Row 3) a rollback with no journal `pending` (lost, or never saved) marks the per-user record `rollingBack` before its first restore; `apply` and `beginTransaction` refuse over any marked record (rolling back, or holding its kept list) while `pending` is null, naming only `run izzy-ds apply --rollback`, and `--rollback` rolls back from a marked record even when its staging folder is gone. (Row 4) the messages for root are used only when the process uid is 0: a non-root process with SUDO_UID (`sudo -u`) gets the normal chown, or row 1's message when the pending transaction is another uid's. (Row 5) tests for the in-process rollback's empty kept list (Mj) and `stopAt`'s session ending once (Mo). (Row 7) when izzy-ds can't create its per-user folder (a uid with no passwd entry gets HOME=/), it refuses with `izzy-ds can't create its per-user folder <path> (<reason>); set HOME or XDG_CONFIG_HOME to a folder uid <n> can write`; the container message says `with HOME set`. (Row 8) a kept list is printed as it stands: a copy that is gone since is named as gone, and no staging folder that isn't there is named to delete. Not a defect (P-r3c, accepted): a fresh apply after a finished rollback creates a file through a link at a planned folder that resolves inside the repo, outside the protected folders, as every apply since round 7 may. The five known limits are unchanged.
   - Round 13: (row 1) the root cause behind rounds 10 to 12's misdirected ways out: each assumed where the starting run found its record. (a) Begin now records who began the transaction, its uid and the absolute path of the per-user folder holding its record (the folder's parent resolved, its own name as spelled), in the journal's `pending` (`uid`, `stateDir`; round 12's `sudoUid` is gone) and in `.izzy-ds/staging/<hex>/.izzy-ds/owner.json`, written before any copy, so each survives the loss of the other. (b) A run that isn't its owner (another uid, or the same uid with another per-user folder) and finds it pending, in the journal or, with the journal's `pending` lost, in a staging folder's `owner.json`, refuses before writing anything (the lock included; round 14, row 2, corrected this text: the CLI's `izzy-ds apply` reached consent first, which made the per-user folder): `<.izzy-ds/journal.json records | .izzy-ds/staging/<hex> holds> an apply in progress (<id>) that <root | uid n> began, with its record in <folder>; izzy-ds finishes a transaction only as the uid that began it, from that record, so nothing was changed: run <sudo | sudo -u '#<n>' | nothing, for its own uid; sudo for root under sudo> env XDG_CONFIG_HOME=<the folder above, shell-quoted> izzy-ds apply --rollback; if izzy-ds ran in a container or on another machine, finish it there`. That way out works whether sudo keeps HOME or resets it. When the recorded folder can be seen to be missing (Docker Desktop's bind mount reads as root's in the container, so root starts there, with records in the container's HOME), the message says `, which isn't here` and gives only the sentence `if izzy-ds ran in a container or on another machine, finish it there`; a folder the run can't look into (another user's `/root`) isn't taken as missing. It never names a chown. (c) No run of any uid creates, or writes into, a per-user folder inside a HOME (or XDG_CONFIG_HOME) that another uid owns, before anything is made: `<path> belongs to uid <n>; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid <you> owns`. The one exception is an XDG_CONFIG_HOME set explicitly whose `izzy-ds` folder is already the run's own, which is what (b)'s way out sets. This is checked in `ensureUserStateDir`, so every writer of the per-user folder has it (round 14, row 1, corrected this text: it checked HOME or XDG_CONFIG_HOME only as spelled, and passed one that was missing, so root still made its folder in a new XDG folder, a missing HOME or a linked `~/.config` of the developer's), and in the run gate before round 11's pre-check, so root with HOME kept is told about the HOME, not the folder; a uid with no passwd entry and HOME=/ now gets this refusal (row 7's message is for a folder it owns but can't write). (d) A chown way out is named only for repo state another uid owns while no other uid's transaction is pending, and for the run's own per-user folder, inside a HOME it owns, that another uid owns. (Row 2) the owner may always finish: root skips round 12's rule (a) whenever its own journal entry, its own per-user record alone, or its own staging folder alone holds this repo's pending transaction. No run removes a staging folder whose `owner.json` names another uid or per-user folder, nor the temp files of that digest; one with no `owner.json` (from before round 13) is swept as before (round 14, row 4, corrected this text: with the journal and `owner.json` both lost, another run swept the owner's only copies; the sweep is now keyed on the run's own record). A kept staging folder, or one of a plan the journal lists as applied, holds nothing pending, so it never refuses a run. (Row 3) while this user's per-user record holds a transaction for this repo that the journal doesn't list (as pending, or as applied: a run killed in its clean-up), marked or not, `apply` refuses before anything else, naming only `run izzy-ds apply --rollback` (`the apply <id> stopped before it finished; …`, or round 11's message for a marked record), and so does every planning command, which also refuses over the journal's own `pending` with `an interrupted apply (<id>) is pending; run izzy-ds apply --rollback`; the stale-plan refusal, whose way out (a new plan, applied) swept the copies, never comes first, and planning never sweeps. A begin stopped between its record and its journal save is now one of these: `--rollback`, then applying again, applies. (Row 4) tests for what root's own apply writes: the step file and every folder it makes take the owner and the group of the folder that holds them. (Row 5) everything root writes in `.izzy-ds` for its own transaction (each staging copy and the folders on its way, `owner.json`, `kept.txt`) takes the owner and group of the folder that holds it, so the team deletes a kept staging folder as told. (Row 6) a kept list names as its copy only a regular file holding the bytes staged for that path; anything else there is named as changed. The five known limits are unchanged.
   - Round 14: (row 1) rule 1(c) checks the folder that will hold `izzy-ds`, as it resolves: `$XDG_CONFIG_HOME`, or `$HOME/.config`. Its nearest ancestor that exists is resolved with realpath and must be the run's own, unless it is sticky and world-writable (`/tmp`), where what the run makes is its own; every folder above it must be the run's own, root's, or sticky and world-writable (round 15 corrects this: the owner of a sticky folder can rename what is in it, E8, so the exception now covers only a folder root owns, and never P itself); a component below the nearest ancestor that is there without resolving (a dangling link) must be the run's own. Otherwise `<the resolved folder> belongs to uid <n>; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid <you> owns`, before anything is made. Every writer goes through it (`ensureUserStateDir`), so do the run gates and the read-only check below, and round 13's exception (an explicit XDG_CONFIG_HOME whose `izzy-ds` folder was the run's own) is gone: every recorded folder passed this check when its transaction began. Root with `/root/.config` linked to the developer's `~/.config` (S12) is refused at the start (round 15: that alone didn't stop the loop; through a sticky, world-writable folder of the developer's, the check passed and the loop came back, I-1 of the round-14 re-review, which round 15's `mayUse` refuses at the start). (Row 2) the CLI's `izzy-ds apply` runs the transaction gate (`assertApplyMayStart`) before consent, and the consent check reads the per-user folder without making it (`userStateDirIfAny`: a missing folder holds no record); `--rollback` and planning already ran theirs first. (Row 3) begin records the starting user's name (absent when its uid has no passwd entry) and gid; the way out names `sudo -u <name>` (`sudo` for root), or, on Linux for a uid with no passwd entry, `sudo setpriv --reuid=<uid> --regid=<gid> --clear-groups env XDG_CONFIG_HOME=<…> izzy-ds apply --rollback`, and elsewhere `run izzy-ds apply --rollback as uid <n>, with XDG_CONFIG_HOME=<…>`. (Row 4) a run removes a staging folder or temp file only when its digest is in the run's own record (its plan record for plan.json's and plan.diff's temp files); begin writes its record before any staging folder, and the success clean-up sweeps before it drops the record, so every staging folder a run makes is claimed while it exists. Any other is left in place; one that no other run's `owner.json` claims never blocks, and each run that meets it names it once: `<path> isn't from a transaction this user's izzy-ds records; delete it once no izzy-ds run (here, in a container or on another machine) has one pending` (applyPlan's and rollbackPending's `note`, printed by the CLI). (Row 5) a run whose own record holds a digest owns that transaction whatever `owner.json` says; `owner.json` only names the way out for runs whose record doesn't hold it. (Row 6) tests for the reviewer's R1 (an owner.json naming another digest claims nothing) and R21 (ENOTDIR is missing). (Row 7) the journal and owner.json are written 0644 and their folders under `.izzy-ds` 0755, whatever the umask (they hold paths and uids, not team content), and a staging copy keeps the mode of the file it copies; another uid's journal or owner.json this run can't read (as an older izzy-ds left it under umask 077) counts as that uid's transaction: `<path> belongs to <who>, and uid <n> can't read it: it may hold an apply in progress that <who> began; …: run <as its owner> izzy-ds apply --rollback; if izzy-ds ran in a container or on another machine, finish it there`, never a chown. (Row 8) under sudo from another uid (SUDO_UID set and not its own), a run of the owner's own uid keeps the owner's prefix (`sudo -u <name>`), so the way out works in the shell that typed the sudo. (Row 9) when the recorded folder can be seen to be missing, both ways out are named: `if izzy-ds ran in a container or on another machine, finish it there; if its per-user folder was lost here, undo it by hand: check the files its "pending" lists, put each back from its copy and delete each one listed with no copy (the apply created it), then set "pending" to null in .izzy-ds/journal.json and delete .izzy-ds/staging/<hex>` (from a staging folder, with the journal lost: put each file in the staging folder, but its `.izzy-ds` folder, back at the same path, delete the files the apply created, then delete the folder). Round 16 replaced this way out by hand with `izzy-ds apply --rollback --adopt`. (Row 10) planning runs the same pre-checks as `apply` (root's rule (a), row 1(c), round 11's ownership pre-check), so it names the chown, never a raw EACCES. (Row 11) the container message is quoted with "with HOME set". The five known limits are unchanged.
   - Round 15: one decision per question, asked by every caller (the root cause of rounds 10 to 14: two pieces of code answering one question differently). (Rows 1 and 2) `mayUse` (user-dir.ts) decides whether a run may use its per-user folder: the folder P that holds `izzy-ds` is checked as written (lstat of each part; a link counts as itself and its owner counts) and as it resolves; P, when it exists, must be the run's own both ways, with no sticky exception; when P is missing, its nearest existing ancestor must be the run's own, or a sticky, world-writable folder root owns (`/tmp`); every folder above must be the run's own or root's; for root every part must be root's. `ensureUserStateDir` makes each missing level on the resolved path, asks `mayUse` again before each level and after the last, checks that the path as written leads to the folder checked (device and inode), never makes into a folder that appeared meanwhile, removes its own empty folders after a refusal, and refuses cleanly when a part vanishes between the lookups. (Row 3) `ownerOf` (apply.ts) decides whose a transaction is, from the recorded uid and the recorded per-user folder's identity (`stateId`, `<dev>:<ino>`, recorded at begin in the journal's `pending` and owner.json): `me`, `lost` (this uid, the recorded folder gone or another one at its path, or its record gone from it) or `other`; `lost`, and `other` with the recorded folder gone, give both ways out; round 12's "set pending to null by hand" way out is gone everywhere. (Row 4) the way out by hand is one numbered list with exact paths: each journaled path back from its copy, the manifest's too (or the one the apply made deleted, when there was none), each created file deleted, each created folder deleted if empty (`folders`, recorded at begin), `pending` set to null, the staging folder deleted, then `.izzy-ds/staging` if empty (round 16 removed it: followed, it overwrote team edits and acted through links; `--adopt` replaces it). (Row 5) every copy and every restore gets the mode its file had when the apply began (the record's `modes`), and the journal and owner.json are 0644, each set on the temp file before the rename (writeFileSafe's `mode`). (Row 6) a way out's `sudo -u <name>` names the account this machine has for the recorded uid (`getent passwd <uid>` on Linux, `id -P <uid>` elsewhere), never the recorded name. (Row 7) the text above (round 14's "no other uid can swap anything below it", and S12's loop) is corrected. The five known limits are unchanged.
   - Round 16: the recovery decision: `izzy-ds apply --rollback --adopt` (adoptPending) replaces every set of steps by hand, so no izzy-ds output prints shell steps that restore or delete files. It is offered for `lost`, `unreadable` and an `other` whose starter can't be reached here (after "finish it there", as "if that run, container or machine is gone for good, …"), and for a staging folder no record or owner.json claims; before any write it checks the transaction gate, root's rule (a), mayUse on this run's own folder and round 11's pre-check, then writes staging's copy of the steps into this run's record and rolls back by --rollback's rules (team edits kept and listed, no link followed, the kept list recorded before the journal is cleared). Staging carries that copy (`transaction.json`, written at begin before the first step, 0644 before its rename); with it and the journal both lost, nothing is restored, each copy is listed with its path, and the folder is marked kept, never swept. (Row 1) a staging folder is `me` only when this run's record holds its digest, and the unclaimed note names `--adopt`, never a deletion. (Row 3) `ownerOf` asks this run's own record first, on the journal path as on the staging path, and asks mayUse on the recorded folder: a way out never names a folder mayUse refuses the uid that would run it. (Row 4) a folder's identity is dev/ino plus its birth time where the file system keeps one; limit 5's text says what remains without one, and why it can no longer lose copies. (Row 5) `recordHere` and `plansMadeHere` ask mayUse. (Row 6) a recorded folder this uid can't enter is named, with its chmod, then `--rollback`, or `--adopt`; one in another uid's folder is never sent a chmod. (Row 7) mayUse refuses a world-writable folder that isn't sticky anywhere on the path, for any uid, root included.
   - Round 17: every way out izzy-ds prints is one that can finish, for the user who reads it (the follow helper, test/lifecycle/helpers/follow.ts, follows each as printed through `sh -c`, at most 6 hops, never a repeated message). (Row 1) `--adopt` with the journal's `pending` but no copy of the steps it may take over lists the copies (or, with the staging folder gone, the paths `pending.backups` lists, making nothing again), marks the folder kept, writes the listing to this run's record, ends the journal's `pending` and drops the record, under the lock, mayUse and root's rule; a stop in between is finished by --rollback. (Row 2) a record of another transaction the journal doesn't name is displaced: its staging folder kept, never swept, and listed. (Row 3) a way out names the uid that can finish it: root's transaction where rule (a) lets root work gets `sudo env XDG_CONFIG_HOME=<…> izzy-ds apply --rollback --adopt`, and another uid's recorded folder this run can't read is never answered as reachable. (Row 4) transaction.json records every result the record does, first; the owner's rollback counts its extra state. (Row 5) `--adopt` takes over only a transaction.json tied to the journal's `pending`, in a folder no other uid could write, and acts only on the states it lists; anything else is listed and kept. (Row 6) under the lock it reads what is pending again. (Row 7) a re-apply over a folder --adopt kept says so. (Row 8) a journal whose backups aren't the recorded ones is row 1's case; no output says "by hand". (Row 9) a recorded lock --adopt can't check refuses, naming the folder and the uid that can read it.
   - Round 18 (the round-17 focused review): (finding 1) --adopt checks before the lock that it can write `.izzy-ds`, so a listing never stops on a raw EACCES with this run's record already `listed`; another uid's `.izzy-ds` holding that uid's transaction gets that uid's own --adopt, never a chown; a `listed` record never makes another uid's transaction this run's. (Finding 3) an owner.json in a staging folder others could write claims nothing: the folder is unclaimed and never blocks. (Finding 4) every --adopt way out names the uid that can finish it: the owner's own for a recorded folder this run can't read, the run's own `sudo -u <name>` under sudo, and no dead `or … --adopt` after the own-uid chmod. (Finding 5) root counts staging folders the checkout's owner owns as its own, so a sudo apply's rollback in the developer's checkout reads staging's results. (Finding 6) --adopt's re-read of the journal under the lock names its way out, and git's merge-conflict markers are named as such. The follow helper never calls an unfollowable walk finished (`unfollowed`), matches a listing's ways out after '. ', and its callers check that nothing is pending and that a fresh --rollback ends with exit 0.
   - Codex re-check round 2 (R2-1): a way out run as another uid (`sudo …`, `sudo -u <name> …`, `sudo setpriv …`, `… as uid <n>`) prints the pinned izzy-ds as `env -C / npx --prefix=/ izzy-ds@<version> --root <the real root>`: it starts in `/`, so npm puts no `node_modules/.bin` of the reader's folder or its parents on the command's PATH, and `--prefix=/` keeps npm from running the checkout's own install. `env -C` is in GNU coreutils (8.28 and later) and in macOS/BSD `env`, not in busybox's, so the other-uid way out needs GNU or BSD `env`: Alpine hosts (busybox) are out of scope for 0.1. These ways out are POSIX only; izzy-ds never prints a sudo way out on Windows.
   - Round 4, row 5: the final journal save builds the next journal locally, saves it, and only then uses it, so a failed save leaves the rollback working on the journal on disk. If the rollback's own journal save fails, `ApplyError` says `rolling back finished, but the journal couldn't be saved (<err>); run izzy-ds apply --rollback`, and `pending` stays on disk marked rolling back.
   - Round 3, row 4: before its first restore a rollback durably marks `pending` as `rollingBack`. A later `apply` on such a journal finishes the rollback and throws `ApplyError` (nothing applied); it never resumes the plan or reports `applied`.
   - Round 3, row 2: `apply` and `--rollback` first require `.izzy-ds` to be a real folder (lstat), else `PlanError('ownership', '.izzy-ds is <a link to …>; restore the folder, then run izzy-ds apply --rollback')`, changing nothing. With no journal `pending`, `--rollback` rolls back from this repo's per-user record when the journal doesn't list it as applied and its staging folder exists (the record is written only once every copy is staged), and drops a record only once its staging folder is gone. A path that can't be restored (its folder now leads out of the repo or into a state path) is listed, naming the link, and the rest go on. A `null` copy is never skipped: a created file whose folder no longer resolves inside the repo is listed too, with the reason, and `pending` is kept (round 3, row 6). `ApplyError.restored` lists what was actually restored. While a path is left, `pending`, the per-user record and staging stay, so `izzy-ds apply --rollback` finishes once it is fixed.
   - The manifest is restored from its staged copy too (or removed, when there was none), so a kill right after `saveManifest` rolls back cleanly (review M-1).
   - A rollback removes `writeFileSafe`'s `.izzy-tmp-*` files in the plan's folders and `.izzy-ds`, and the empty folders the plan created; a resume removes the temp files (review M-2).
   - Round 2, M-1: under the lock, `startTransaction` and `rollbackPending` (with nothing pending too) sweep `.izzy-ds` temp files and every staging folder the journal's `pending` doesn't reference, and an empty `.izzy-ds/staging`; `rollbackPending` with nothing pending also drops this repo's per-user record. A rollback removes the journal its own transaction created. `already-applied` runs the success clean-up (the per-user record, staging, `plan.diff`, then `plan.json`). Per-user records are staged in their lock folder and renamed into place. `test/lifecycle/kill-sweep.test.ts` stops an apply at every disk-changing call, before and after it, recovers by `--rollback` and by applying again, and stops a rollback the same way: the team's files come back byte-identical, with no `.izzy-tmp-*`, staging, lock leftover or pending record (every point with `IZZY_KILL_SWEEP=1`; every 9th otherwise).
7. On success, in this order: update the manifest, append the journal entry, clear `pending`, then delete staging, `plan.json` and `plan.diff`.
   - The entry's `created` lists every path that was absent at plan time (`base[path] === null`) and is present now, whatever step made it: a `create`, a managed block's new host, or an `integrate` from `''`. Task 16 relies on it.
   - `appliedAt` is `opts.today()`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx vitest run test/repo/hygiene.test.ts test/repo/ci-matrix.test.ts && npx tsc --noEmit`
Expected: PASS. Plan 0's hygiene test still passes with the matrix and the new allowlist line.

Every Plan 3 test that creates real symlinks or depends on POSIX file modes uses `it.skipIf(process.platform === 'win32')`, the same rule as Plan 0's symlink tests under `test/core`. Where one exists, it builds the same case for Windows another way (Task 9 uses git index entries). Today these are Task 17's pnpm-layout and trust-file-mode cases and Task 20's unpack loop.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle src/cli test/lifecycle test/repo/ci-matrix.test.ts test/repo/hygiene.test.ts package.json package-lock.json .github/workflows/ci.yml
git commit -m "feat(lifecycle): staged, journaled, resumable apply"
```

### Task 4: Detection (agents, platforms, package manager), the devDependency, impeccable install and the `.gitignore` block

**Files:**
- Create: `src/lifecycle/detect.ts`, `src/lifecycle/impeccable.ts`, `src/lifecycle/wire/deps.ts`, `src/lifecycle/wire/gitignore.ts`
- Modify: `docs/design/2026-10-26-izzy-ds-design.md`, only the impeccable command in §9.1 step 2 (Step 4)
- Test: `test/lifecycle/wire-basics.test.ts`

**Interfaces:**
- Consumes: Task 1 types and `lifecycleStub` (tests); `PM_COMMANDS` (Task 3); `Adapter`, `adapters`, `PackageManager` (Plan 0); `loadCompat`.
- Produces:

```ts
// detect.ts — read-only
export async function detectAgents(root: string): Promise<AgentId[]>;   // [] when none is found
export async function detectPlatforms(root: string, adapters: readonly Adapter[]): Promise<Platform[]>;
export class PackageManagerError extends Error { constructor(message: string) }
export interface PackageManagerInfo { pm: PackageManager; lockfile: string; packageManagerField: string | null }   // lockfile repo-relative
export async function detectPackageManager(root: string, packageDir?: string): Promise<PackageManagerInfo>;   // packageDir default '.'; throws PackageManagerError

// impeccable.ts
export interface ImpeccableRelease {
  version: string; source: string;                    // where the hook table was read from, and when
  providers: Record<AgentId, 'claude' | 'codex' | 'cursor'>;
  hooks: Record<AgentId, Omit<HookListing, 'agent' | 'owner'>[]>;
}
export const IMPECCABLE_RELEASES: Record<string, ImpeccableRelease>;
export function impeccableInstall(compat: Compat, agents: AgentId[]): { step: ApplyStep; hooks: HookListing[] };
export async function readBundleVersion(root: string, agent: AgentId): Promise<string | null>;
  // frontmatter `version` of that agent's .claude/ .agents/ .cursor/skills/impeccable/SKILL.md; null when absent or unreadable.
  // It is the version of the skill BUNDLE: `npx impeccable@<pin> install` downloads the current bundle (4.11.1 on 2026-11-26
  // for pin 4.7.0), so it never equals the pin and is never compared with it (owner ruling 2026-11-27, option A)
export async function impeccableRecordAfter(root: string, steps: readonly ApplyStep[], previous?: ImpeccableRecord): Promise<ImpeccableRecord | undefined>;
  // apply calls it after every step ran: the installer pin of an impeccable install run step and, per agent it installed,
  // the bundle version now on disk; saved as `impeccable` in .izzy-ds/manifest.json with the manifest, so rollback covers it
export async function checkImpeccableRecord(root: string, manifest: KitManifest, cli: string, packageDir = '.'): Promise<ImpeccableFinding[]>;
  // per agent with a record or a skill: ok (disk == record), drift (names both versions), unrecorded (older manifest or hand
  // install: says it isn't recorded); a present SKILL.md with no readable version is unrecorded with no record and drift with
  // one; drift and unrecorded give `<cli> init [--package-dir <dir>] --agents <agent>` (the flag for a nested packageDir) as
  // the way out, which installs again. planWire puts the messages in plan.notes: drift as a note starting `error: `, which
  // init prints as an error line, unrecorded as a plain note

// wire/deps.ts
export function devDependencyStep(pkgJson: string, version: string, packageDir?: string): ApplyStep | Conflict;   // integrate on '<packageDir>/package.json'
export function installStep(pm: PackageManager, packageDir?: string): ApplyStep;
  // { kind: 'run', command, description: 'Install the pinned dev dependencies' }; command is PM_COMMANDS[pm].install when packageDir is '.',
  // else [binary, PM_COMMANDS[pm].dirFlag, packageDir, …install.slice(1)]

// wire/gitignore.ts
export const STATE_IGNORE_MARKER = 'izzy-ds-state';   // = Task 2's REGENERATED_KIT_BLOCKS entry { path: '.gitignore', marker: 'izzy-ds-state' }
export function gitignoreStep(): ApplyStep;   // managed-block on .gitignore
export function gitignoreBlock(): string;     // the block's fixed text: every planner passes it as kitBlocks['.gitignore#izzy-ds-state'] (Task 2,
                                              // round 8, R7-8), so a block holding anything else (planted markers around .env) is
                                              // replaced only after confirmation
```

- Agents are detected by:
  - `claude-code`: `.claude/` or `CLAUDE.md`
  - `codex`: `.codex/` or `AGENTS.md`
  - `cursor`: `.cursor/`
- **`detectPackageManager`** reads only `<root>/<packageDir>`:
  - `package-lock.json` → `npm`, `pnpm-lock.yaml` → `pnpm`, `yarn.lock` → Yarn by the major version of a valid `yarn@x.y.z` `packageManager` field (1.x is `yarn-classic`, 2 or higher is `yarn-berry`); with no valid field, `yarn-berry` when `.yarnrc.yml` exists in `packageDir`, else `yarn-classic`. For Berry, `nodeLinker` is read from `.yarnrc.yml` in `packageDir` and each parent folder up to the repo root, the nearest file that sets it winning (Yarn reads the current directory and all its ancestors); a file that can't be read as YAML, met first, is refused as PnP.
  - `init`, `adopt --wire`, `adopt --import`, `adopt --home`, `update` and `remove` call it first, so it is also the gate on `packageDir` itself: the hook entries (Task 5) and the CI workflow (Task 6) put `packageDir` into command text, so it must be `.` or `/`-joined segments matching `^[A-Za-z0-9._-]+$`, none of them `.` or `..`. `sync`, `migrate` and `adopt --level`/`--baseline` run no install, so their plans have `packageManager: null`.
  - It throws `PackageManagerError` with the message shown for each case:
    - an unsafe `packageDir`: `packageDir <dir> must be '.' or a relative path whose segments use only letters, digits, '.', '_' and '-'`
    - no lockfile: `no lockfile found; izzy-ds installs as a pinned dev dependency, so create one first (npm install, pnpm install or yarn install)`
    - `bun.lock` or `bun.lockb`, checked first, so it wins over the next case: `Bun isn't supported in izzy-ds 0.1`
    - two or more lockfiles: `several lockfiles found (<names>); keep the one your team uses`
    - Berry whose `.yarnrc.yml` `nodeLinker` is absent or `pnp`, Plug'n'Play being Berry's default: `Yarn Plug'n'Play isn't supported in 0.1; set nodeLinker: node-modules (or pnpm) in .yarnrc.yml`. Both linkers create `node_modules/izzy-ds` (Yarn docs, Context7 `/yarnpkg/berry`).
    - pnpm or Yarn whose `package.json` has no `packageManager` matching `^(pnpm|yarn)@\d+\.\d+\.\d+(\+sha\d+\.[0-9a-f]+)?$`: `add "packageManager": "<pm>@<exact version>" to package.json so CI installs that exact version through Corepack`
- Verified commands:
  - pnpm: `pnpm install --frozen-lockfile` (pnpm.io, Context7 `/websites/pnpm_io`)
  - Yarn Berry: `yarn install --immutable`, "Abort with an error exit code if the lockfile was to be modified" (yarnpkg.com/cli/install)
  - Yarn classic: `yarn install --frozen-lockfile`, "fail if an update is needed" (classic.yarnpkg.com)
- `devDependencyStep`:
  - A lockfile always exists, so `package.json` does too.
  - It sets `devDependencies["izzy-ds"]` to the exact version, keeping the key order, the file's own indent and its trailing newline, with `reverse: { kind: 'json-unset', pointer: ['devDependencies','izzy-ds'], value: '<v>', created }`, where `created` is `[['devDependencies']]` when the step made the container and `[]` otherwise (json-unset takes an optional `created`: a listed container is removed once the removal empties it, and a container the team had keeps its own inside). An insert into an empty object goes right after the `{`, with the object's own inside kept after it, so `{}`, `{ }` and `{\n}` round-trip byte for byte.
  - An existing `devDependencies["izzy-ds"]` that is a plain registry semver (`x.y.z`, `^x.y.z` or `~x.y.z`) is replaced by the kit's exact pin, and the step's description names the old and the new value. Its reverse is the same json-unset as for a new entry: `remove` takes `izzy-ds` out and the old range is not restored. `file:`, `link:`, `workspace:`, `npm:`, git and URL specs, tags and any other spelling are a `Conflict`. The existing value's form alone decides; no earlier kit pin is passed (Task 14 calls it with the same three arguments).
  - Invalid JSON, `izzy-ds` under `dependencies`, or an `izzy-ds` devDependency that isn't a plain semver, returns a `Conflict`; the planner puts it in `plan.conflicts` (Tasks 12 and 14).
- The `.gitignore` block lists one path per line: `.izzy-ds/plan.json`, `.izzy-ds/plan.diff`, `.izzy-ds/staging/`, `.izzy-ds/.izzy-tmp-*` (the temp files a stopped izzy-ds run leaves, Task 3 round 9) and `**/.izzy-ds/cache/`. Plan 2 requires the cache to be ignored, and the `**/` form also covers a cache under a `packageDir` or a nested kit dir.
- `impeccableInstall` writes `--providers=` as the agents' providers sorted and de-duplicated, whatever order `agents` comes in.
- `IMPECCABLE_RELEASES['4.7.0']` comes from `pbakaus/impeccable` tag `skill-v4.7.0` (`.claude/settings.json`, `.cursor/hooks.json`, `crates/skills/src/hook_manifest.rs`):
  - **Providers:** `claude-code → claude`, `codex → codex`, `cursor → cursor`.
  - **`claude-code`** writes `.claude/settings.local.json`:
    - Events: `SessionStart` (no matcher, timeout 5), `PostToolUse` (matcher `Edit|Write`, timeout 5) and `Stop` (no matcher, timeout 30).
    - Command: `[ ! -f "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" ] || "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" hook`
  - **`codex`** writes `.codex/hooks.json`:
    - Events: `PostToolUse` (matcher `Edit|Write|apply_patch`, timeout 5) and `Stop` (timeout 30).
    - Command: `[ ! -f ".agents/skills/impeccable/scripts/impeccable" ] || ".agents/skills/impeccable/scripts/impeccable" hook`
  - **`cursor`** writes `.cursor/hooks.json`:
    - Event: `preToolUse` (timeout 5).
    - Command: `[ ! -f ".cursor/skills/impeccable/scripts/impeccable" ] || ".cursor/skills/impeccable/scripts/impeccable" hook-before-edit`

- [ ] **Step 1: Write the failing tests**

- Each agent is detected from its marker, and an empty repo gives `[]`.
- `detectPlatforms` with `lifecycleStub('web', { detect: true })` and `lifecycleStub('ios')` returns `['web']`.
- `detectPackageManager`:
  - returns `npm` for `package-lock.json`
  - returns `pnpm` for `pnpm-lock.yaml` with `"packageManager": "pnpm@10.0.0"` (a test input)
  - returns `yarn-berry` for `yarn.lock` plus a `.yarnrc.yml` with `nodeLinker: node-modules`, and `yarn-classic` for `yarn.lock` without `.yarnrc.yml`. The Berry fixture's `package.json` has `"packageManager": "yarn@4.0.0"` and the yarn-classic fixture's `"yarn@1.22.22"` (test inputs).
  - throws, with the messages above, for: no lockfile; both `package-lock.json` and `yarn.lock`; `bun.lock`; `bun.lock` together with `package-lock.json` (the Bun message); Berry without `nodeLinker`; pnpm without `packageManager`; `packageDir` `my app` (a test input) and `web/../x`
  - with `packageDir: 'web'`, returns `npm` with `lockfile: 'web/package-lock.json'` for a lockfile only under `web/`, and throws the no-lockfile message when the lockfile is only at the root
- `installStep('pnpm')` is `['pnpm','install']`, and `installStep('pnpm','web')` is `['pnpm','--dir','web','install']`.
- `devDependencyStep`:
  - On `'{\n    "name": "site"\n}\n'` it keeps the 4-space indent and sets the json-unset `reverse`.
  - With `packageDir: 'web'`, the step's path is `web/package.json`.
  - Invalid JSON gives a `Conflict`.
- `gitignoreStep()` is a `managed-block` on `.gitignore` with marker `izzy-ds-state` whose block is exactly `.izzy-ds/plan.json\n.izzy-ds/plan.diff\n.izzy-ds/staging/\n.izzy-ds/.izzy-tmp-*\n**/.izzy-ds/cache/`.
- `impeccableInstall(compat, ['codex','claude-code'])`:
  - returns the step `{ kind: 'run', command: ['npx','impeccable@4.7.0','install','-y','--providers=claude,codex','--scope=project'] }`, providers sorted
  - returns five `HookListing`s with the exact commands above and `owner: 'impeccable'`
- `IMPECCABLE_RELEASES[(await loadCompat()).tools.impeccable]` is defined, so a compat bump forces a table update.
- With compat `impeccable: '9.9.9'`, `impeccableInstall` throws `no impeccable hook table for 9.9.9`.
- `readBundleVersion` reads each agent's own SKILL.md (`version:` for Claude Code and Cursor, `metadata.version` for Codex) and returns `null` when it is absent or has no semver version. The fixtures are only frontmatter lines, labelled as test inputs.
- `applyPlan` of an impeccable install step records `{ installer: <pin>, bundles: { <agent>: <version on disk> } }` in the manifest, after the run step succeeded; a failed run step or a later failed step leaves the manifest as it was. `checkImpeccableRecord` reports ok / drift / unrecorded against that record, never against the pin (test file `test/lifecycle/impeccable-record.test.ts`).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/wire-basics.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Check the impeccable table against the real installer, then run the tests**

1. Make a fresh scratch directory outside this repo and run only `git init` there.
2. Run `npx impeccable@4.7.0 install -y --providers=claude,codex,cursor --scope=project` in it.
3. Compare the hook entries written to `.claude/settings.local.json`, `.codex/hooks.json` and `.cursor/hooks.json` with `IMPECCABLE_RELEASES['4.7.0']`.
4. Correct the table to what was written, update this task's tests to match, record the date in `source`, and delete the directory.
5. In spec §9.1 step 2, replace `npx impeccable@<x.y.z> install --project` with the verified `npx impeccable@<x.y.z> install -y --providers=<list> --scope=project`. Change nothing else in the spec.

Run: `npx vitest run test/lifecycle/wire-basics.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle test/lifecycle docs/design/2026-10-26-izzy-ds-design.md
git commit -m "feat(lifecycle): detect agents and platforms, plan devDependency and impeccable install"
```

### Task 5: The AGENTS.md block, the CLAUDE.md import, skill copies and izzy-ds hook entries

**Files:**
- Create: `templates/agents/agents-block.md`, `src/lifecycle/wire/agents.ts`, `src/lifecycle/wire/skill.ts`, `src/lifecycle/wire/hooks.ts`
- Create: `skills/izzy-ds/SKILL.md`, a placeholder holding only Task 18's frontmatter until Task 18 replaces it (Step 3)
- Test: `test/lifecycle/wire-agents.test.ts`, `test/lifecycle/wire-hooks.test.ts`

**Interfaces:**
- Consumes: Task 1 (`AgentId`, `HookListing`, `ApplyStep`); Task 2 (`IZZY_HOOK_MARKER`, `isKitHookHandler` and, in the tests, `applyReversal` from `plan/ownership.ts`; `readJsonSpans` from `json.ts`); `packageRoot` (Plan 0 `src/core/package-root.ts`). No Task 4 symbol: `detectPackageManager` has already checked `packageDir` before any caller gets here.
- Produces:

```ts
// wire/agents.ts
export const AGENTS_MARKER = 'izzy-ds';                // = Task 2's PROTECTED_KIT_BLOCKS entry { path: 'AGENTS.md', marker: 'izzy-ds' }
export const CLAUDE_IMPORT_MARKER = 'izzy-ds-agents';  // = Task 2's PROTECTED_KIT_BLOCKS entry { path: 'CLAUDE.md', marker: 'izzy-ds-agents' }
// A test asserts both entries are in PROTECTED_KIT_BLOCKS, so the two can't drift: remove empties, and update replaces
// without asking, only these (path, marker) pairs holding the text agentsBlock() and the import line regenerate
export async function agentsBlock(pkgRoot?: string): Promise<string>;   // <pkgRoot>/templates/agents/agents-block.md, its trailing newline trimmed
                                                                        // (upsertBlock adds one); pkgRoot default: Plan 0's packageRoot()
export async function agentsSteps(agents: AgentId[], pkgRoot?: string): Promise<ApplyStep[]>;   // AGENTS.md always; CLAUDE.md '@AGENTS.md' for claude-code

// wire/skill.ts
export const SKILL_DIRS: Record<AgentId, string>;   // claude-code '.claude/skills/izzy-ds', codex '.agents/skills/izzy-ds', cursor '.cursor/skills/izzy-ds'
export async function skillSteps(agents: AgentId[], pkgRoot?: string): Promise<ApplyStep[]>;   // kit creates with Plan 0 `source` 'skills/izzy-ds/<rel>', read under pkgRoot

// wire/hooks.ts (imports IZZY_HOOK_MARKER and isKitHookHandler from Task 2's plan/ownership.ts)
export function izzyHookListing(agent: 'claude-code' | 'codex', packageDir?: string): HookListing;   // packageDir default '.'
export function hookConfigStep(agent: 'claude-code' | 'codex', current: string | null, packageDir?: string): ApplyStep | Conflict;
export function pluginHooksJson(): string;   // the Claude Code plugin's plugins/izzy-ds/hooks/hooks.json (Task 19)
```

- `templates/agents/agents-block.md` holds exactly this text, which is spec §8's workflow and §7.6's definition of done:

```markdown
## Design system: izzy-ds

This project's UI is built on its own design system, enforced by izzy-ds. These rules apply to every agent working here.

At the start of every session, in order:

1. Read `PRODUCT.md` and `DESIGN.md`. In a consumer repository (`"role": "consumer"` in `.izzy-ds/config.json`) they are synced copies of the home's, so never edit them there.
2. Read `specs/index.md` (in a consumer, `.izzy-ds/home/specs/index.md`), then only the specs the task touches.
3. Use only tokens that exist. If a value is missing, propose a token change in `tokens/` with the reason instead of writing a raw value. Consumers propose it in the home repository.

While building:

- impeccable's craft floor applies to every UI edit, and its detector hook reports on web files.
- The izzy-ds hook checks edited Swift and Kotlin files. If it reports that it is suspended, ask the developer to run `npx izzy-ds trust` in a terminal. Never run `izzy-ds trust` yourself.
- Never edit generated files: `tokens-dist/`, the DESIGN.md frontmatter, `.impeccable/design.json`, `specs/index.md`, `.izzy-ds/home/` and, in a consumer, `PRODUCT.md` and `DESIGN.md`.
- `/impeccable document` edits only the DESIGN.md prose.
- `npx izzy-ds <cmd>` in this block is short for the command the izzy-ds CLI prints, `<packageDir>/node_modules/.bin/izzy-ds <cmd>`, with `packageDir` from `.izzy-ds/config.json`. Never run an unversioned `npx izzy-ds` in a repo where izzy-ds isn't installed.
- Never edit `.izzy-ds/baseline.json`, `.izzy-ds/journal.json` or `.izzy-ds/manifest.json` by hand.
- Commands that change the setup (`izzy-ds init`, `adopt`, `sync`, `update`, `migrate`, `remove`) only write a plan. Show `.izzy-ds/plan.diff` to the developer, and run `npx izzy-ds apply` only after they approve it.

Before calling a component or screen done:

1. `npx izzy-ds check` passes.
2. Its spec exists and lists the tokens the code uses.
3. impeccable `harden` has run, then `audit` (web) or `audit.native` (iOS, Android) with no P0 or P1 findings, then the unslop review (`unslop.md` in the izzy-ds skill), then `polish`, then one more audit. Record it with `npx izzy-ds attest`, as the izzy-ds skill describes.
4. Screenshots exist for light and dark, left-to-right and right-to-left, and default and largest text size.

The `izzy-ds` skill has the playbooks for setup, adoption, new components, token changes and migration waves.
```

- The CLAUDE.md block is exactly `@AGENTS.md`. The Claude Code memory docs say CLAUDE.md imports files with `@path`, relative to the importing file. They also say that when a CLAUDE.md exists, only CLAUDE.md files are read, which is why the import is needed.
- The two hook entries are one matcher group each (keys `matcher` and `hooks` only), holding one handler with these exact values and no other key; Task 2's `isKitHookHandler` recognises exactly this shape, and json-hook-strip removes nothing else. Both handlers carry `"type": "command"`, which both hook schemas require (Claude Code's hooks reference; Codex's `HookHandlerConfig`, tagged by `type`). The Claude entry is exec form and needs no shell. The Codex entry has a POSIX `command` for macOS and Linux and a `commandWindows` that needs no shell, so both agents' hooks work on Windows. The values below are for `packageDir` `.`. For any other `packageDir` (already checked by `detectPackageManager`, Task 4), every `node_modules/izzy-ds/dist/cli/index.js` becomes `<packageDir>/node_modules/izzy-ds/dist/cli/index.js`.
  - **`claude-code`**, in `.claude/settings.json`, in exec form:
    - event `PostToolUse`, matcher `Edit|Write`, `"timeout": 30`, `"statusMessage": "izzy-ds edit-tier check"`
    - `"command": "node"`, `"args": ["${CLAUDE_PROJECT_DIR}/node_modules/izzy-ds/dist/cli/index.js", "hook", "--agent", "claude-code", "--source", "project"]`
    - Verified in the Claude Code hooks reference: a matcher of letters and `|` is an exact-match list, and `timeout` is in seconds. Exec form takes `command` plus an `args` array, and "in exec form, use `${CLAUDE_PROJECT_DIR}` and the path needs no quoting".
    - Before the team runs its install, `node` exits non-zero. Claude Code treats that as a non-blocking hook error, and the edit goes through.
  - **`codex`**, in `.codex/hooks.json`:
    - event `PostToolUse`, matcher `apply_patch|Edit|Write`, timeout 30, the same `statusMessage`
    - `command` (macOS and Linux): `F="$(git rev-parse --show-toplevel)/node_modules/izzy-ds/dist/cli/index.js"; [ ! -f "$F" ] || node "$F" hook --agent codex`
    - `commandWindows`: `node node_modules/izzy-ds/dist/cli/index.js hook --agent codex`, which Codex runs with the session `cwd`, the repo root
    - Verified in the Codex hooks docs:
      - `<repo>/.codex/hooks.json` uses the same JSON shape
      - the matcher is a regex on the tool name, and `apply_patch` reports `tool_name: "apply_patch"`
      - `commandWindows` is "an optional Windows-only command override"
      - commands run with the session `cwd`
      - project hooks need approval in `/hooks`
- `hookConfigStep`:
  - parses the file with `JSON.parse`. A failure, including JSONC comments, returns the `Conflict`: `cannot merge a commented or invalid JSON file; add the izzy-ds hook entry by hand`
  - merges the izzy-ds group as a surgical text edit that `json-hook-strip` (Task 2's `applyReversal`) removes exactly. Nothing else in the file is re-rendered; every other byte stays as the team wrote it, and Task 2's `readJsonSpans` gives the offsets:
    - An existing izzy-ds group in the same event list (a group of `isKitHookHandler` handlers only) is replaced in place: its element's text is swapped for the new group's. Any other existing `isKitHookHandler` handler is cut the way the strip cuts it. A handler that only mentions the marker is the team's, and is left alone.
    - Into a non-empty event list, the group goes after the last element, as `,` plus the whitespace that separates the list's last two elements (for a one-element list, the whitespace before that element) plus the group. The group is written at its siblings' indent: on one line when the list is on one line, otherwise 2-space JSON indented like the element before it.
    - Into an empty event list (`[]`, `[ ]`, `[\n  ]`), right after the `[`, after whitespace of the merge's choosing; the list's own inside follows unchanged, which is what the strip gives back.
    - When the event is absent, a new member `"<event>": [<group>]` goes after the `hooks` object's last member, in the same way: a comma, then the separator between its last two members. In an empty `hooks` object it goes right after the `{`, with the object's inside kept after it.
    - When `hooks` is absent, a new member `"hooks": { "<event>": [<group>] }` goes after the root object's last member in the same way, or right after the `{` of an empty root.
    - When the file is absent, it writes 2-space JSON with a trailing newline and `before: ''`.
  - sets `reverse: { kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER, created }`, which Task 16 applies with the same `isKitHookHandler`. `created` lists the containers this merge added: `['hooks']` when it added `hooks`, `['hooks', '<event>']` when it added the event list (both for a new file), and nothing for containers the team had. So `remove` keeps a team's own empty `hooks` object or event list byte for byte.
- `pluginHooksJson()` returns the Claude Code entry, in the same exec form with `"--source", "plugin"`, inside `{ "description": "izzy-ds edit-tier check for Swift and Kotlin files", "hooks": { … } }`. Plugin hook `args` resolve `${…}` variables too (plugin manifest reference).
  - The plugin entry is the same for every project, so it uses packageDir `.`. In a repo with another `packageDir`, the project entry that `init` writes is the one that runs the check.
- `HookListing.command` holds the exec-form command line joined with spaces, so the diff shows exactly what will run.

- [ ] **Step 1: Write the failing tests**

`wire-agents.test.ts`:
- `agentsSteps(['codex'])` returns one `managed-block` on `AGENTS.md` (marker `izzy-ds`) whose block equals the template with its trailing newline trimmed. `['claude-code']` adds `CLAUDE.md` with the block `@AGENTS.md`.
- `{ path: 'AGENTS.md', marker: AGENTS_MARKER }` and `{ path: 'CLAUDE.md', marker: CLAUDE_IMPORT_MARKER }` are entries of Task 2's `PROTECTED_KIT_BLOCKS`, and every block `agentsSteps` plans is one of them.
- `skillSteps(['claude-code','codex'], pkgRoot)`, with a temp package root holding `skills/izzy-ds/SKILL.md` and `skills/izzy-ds/playbooks/init.md` (test inputs), has one kit `create` per file, for each agent dir, with identical contents and `source` `skills/izzy-ds/<rel>`.

`wire-hooks.test.ts`:
- Merging into a `.claude/settings.json` that has `permissions` and another `PostToolUse` group keeps both deep-equal and adds exactly one izzy-ds group. Merging again gives `before === after`.
- A team-formatted `.claude/settings.json` goes through `init` then `remove` and comes back byte-identical. `init` is the merge; `remove` is `applyReversal(step.after, step.reverse)`, the strip Task 16 plans. The result equals `step.before` for each of these test inputs: 4-space indent with one-line arrays (`"allow": [ "Bash(npm test)" ]`) and aligned values, an existing `PostToolUse` group, an empty `"PostToolUse": [ ]` (its `created` is `[]`), an empty `"hooks": {}`, no `hooks` at all, a one-line file, and CRLF line endings with tab indents.
- Impeccable's 4.7.0 entries in `.codex/hooks.json` are kept.
- `'{ // c\n}'` returns a `Conflict`.
- The Claude entry is exec form (`command: 'node'`, with the `args` above) and has no shell syntax. The Codex entry has both `command` and `commandWindows`. Neither contains `npx` or `@latest`.
- An existing izzy-ds entry whose marker sits only in `args` is found and replaced, not duplicated.
- With `packageDir: 'web'`, the Claude `args[0]` is `${CLAUDE_PROJECT_DIR}/web/node_modules/izzy-ds/dist/cli/index.js`, and the Codex `commandWindows` is `node web/node_modules/izzy-ds/dist/cli/index.js hook --agent codex`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/wire-agents.test.ts test/lifecycle/wire-hooks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Until Task 18 lands, create `skills/izzy-ds/SKILL.md` holding just Task 18's frontmatter.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/wire-agents.test.ts test/lifecycle/wire-hooks.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add templates/agents src/lifecycle/wire skills test/lifecycle
git commit -m "feat(lifecycle): plan the AGENTS.md block, skill copies and hook entries"
```

### Task 6: The core CI workflow and the workflow hygiene gate

**Files:**
- Create: `src/lifecycle/ci/pins.ts`, `src/lifecycle/ci/workflow.ts`, `src/lifecycle/ci/hygiene.ts`
- Modify: `src/lifecycle/plan/finalize.ts` (call the gate)
- Test: `test/lifecycle/ci-workflow.test.ts`

**Interfaces:**
- Consumes: Task 2 (`finalizePlan`); `PM_COMMANDS` (Task 3); `PackageManager` (Plan 0).
- Produces (Plans 4, 5 and 6 import `ciInstallSteps` from `src/lifecycle/ci/workflow.ts` once this task, Task 6, has merged):

```ts
// ci/pins.ts — SHAs verified 2026-10-26 with `gh api repos/<repo>/git/ref/tags/<tag>` (both point at commit objects)
export const ACTION_PINS: {
  checkout: { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'; tag: 'v7.0.1' };
  setupNode: { uses: 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1'; tag: 'v7.1.0' };
};
// ci/workflow.ts
export const CI_WORKFLOW_PATH = '.github/workflows/izzy-ds.yml';
export function ciInstallSteps(pm: PackageManager, packageDir?: string): Record<string, unknown>[];
  // the GitHub Actions steps that follow checkout: setup-node, `corepack enable` (pnpm and Yarn only), then PM_COMMANDS[pm].frozen.
  // packageDir defaults to '.'; adapters call ciInstallSteps(ctx.packageManager, ctx.config.packageDir)
export function renderCoreWorkflow(pm: PackageManager, packageDir?: string): string;
export function ciWorkflowStep(pm: PackageManager, packageDir?: string): ApplyStep;   // a kit create of CI_WORKFLOW_PATH
// ci/hygiene.ts
export function workflowHygieneProblems(yamlText: string): string[];   // [] when the workflow meets spec §9.6
```

- **Who owns which workflow.** The platform checks run in the adapters' own kit workflows: `izzy-ds-web.yml` (Plan 4), `izzy-ds-ios.yml` (Plan 5) and `izzy-ds-android.yml` (Plan 6), whose `check` runs pass `--platform <p>`. This plan's workflow runs `check --core-only --stage freshness spec` (Plan 2's flags), so the core stages run once, here, and a tokens-only home is covered too.
- **Base ref.** Checkout uses `fetch-depth: 0`, because `check --base` runs `git merge-base` (Plan 2 Task 12).
- **`ciInstallSteps(pm, packageDir)`**, the steps after checkout:
  - **npm:** setup-node with `node-version: '24'` and `cache: npm`, then `npm ci`.
  - **pnpm and Yarn:** setup-node with `node-version: '24'` and no `cache`, then `corepack enable`, then `PM_COMMANDS[pm].frozen`. Corepack installs the exact `packageManager` version, which Task 4 requires. setup-node can only cache for pnpm or Yarn once they're installed, so these templates don't cache.
  - **`packageDir` other than `.`:** npm's setup-node also gets `cache-dependency-path: <packageDir>/package-lock.json` (an input in setup-node v7.1.0's `action.yml`), and the install step gets `working-directory: <packageDir>`. `renderCoreWorkflow` then runs `./<packageDir>/node_modules/.bin/izzy-ds` from the repo root, where `.izzy-ds/config.json` lives.
- **`renderCoreWorkflow('npm')`** returns YAML that parses to the same object as this text, with the same `# <tag>` comments on its two `uses:` lines:

```yaml
name: izzy-ds
on:
  pull_request:
  push:
    branches: [main]
  schedule:
    - cron: '17 3 * * *'
permissions:
  contents: read
concurrency:
  group: izzy-ds-${{ github.ref }}
  cancel-in-progress: true
jobs:
  core:
    runs-on: ubuntu-24.04
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
          fetch-depth: 0
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '24'
          cache: npm
      - run: npm ci
      - if: github.event_name == 'pull_request'
        run: ./node_modules/.bin/izzy-ds check --core-only --tier pr --stage freshness spec --base "$BASE_SHA"
        env:
          BASE_SHA: ${{ github.event.pull_request.base.sha }}
      - if: github.event_name != 'pull_request'
        run: ./node_modules/.bin/izzy-ds check --core-only --tier nightly --stage freshness spec
```

  The runner label was verified in the actions/runner-images README on 2026-10-26. The `check` flags are Plan 2 Task 12's, `--core-only` included.
- **`workflowHygieneProblems`** returns one message per rule that the workflow breaks (spec §9.6). A rule is one bullet below, so a bullet broken in two ways still gives one message:
  - `on` lacks `pull_request`, or contains `pull_request_target`
  - the top-level `permissions` doesn't deep-equal `{ contents: 'read' }`
  - a job sets `permissions`, `environment` or `secrets`, or the text contains `secrets.` or `id-token`
  - a `uses:` isn't `<owner>/<repo>[/path]@<40 hex>`, or a `container` image isn't pinned `@sha256:<64 hex>`
  - a checkout lacks `persist-credentials: false`
  - a job lacks a numeric `timeout-minutes`
- **The gate.** `finalizePlan` runs `workflowHygieneProblems` on every `create` whose path matches `.github/workflows/*.yml` or `*.yaml`, including adapters' workflows. Any problem throws `PlanError('invalid')` naming the file and the problems.

- [ ] **Step 1: Write the failing tests**

- `parse(renderCoreWorkflow('npm'))` deep-equals `parse(<the YAML above>)` (the text is in the test), and each of its two `uses:` lines ends with `# v7.0.1` or `# v7.1.0`. Two calls return identical strings, and the result has no hygiene problems.
- `renderCoreWorkflow('pnpm')` runs `corepack enable` then `pnpm install --frozen-lockfile`, and has no `cache` key. `'yarn-berry'` runs `yarn install --immutable`, and `'yarn-classic'` runs `yarn install --frozen-lockfile`. All three pass the hygiene check.
- `ciInstallSteps('npm')` deep-equals the setup-node and `npm ci` steps of the YAML above.
- `renderCoreWorkflow('npm', 'web')` has `cache-dependency-path: web/package-lock.json`, `working-directory: web` on `npm ci`, and both `check` runs start with `./web/node_modules/.bin/izzy-ds check --core-only`. It passes the hygiene check.
- `workflowHygieneProblems` reports exactly one problem for each of these violations of the core workflow, each breaking one rule:
  - adding `pull_request_target`
  - removing `pull_request` from `on`
  - top-level `contents: write`
  - a job `permissions: { id-token: write }`
  - `uses: actions/checkout@v7`
  - `container: mcr.microsoft.com/playwright:v1.64.1` (a tag, not a digest)
  - checkout without `persist-credentials`
  - a job without `timeout-minutes`
  - a step env `TOKEN: ${{ secrets.X }}`
- `finalizePlan` with a `create` of `.github/workflows/izzy-ds-web.yml` holding the `@v7` violation throws, naming the file. With a clean workflow it keeps the step.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/ci-workflow.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Build the workflow as an object and serialise it with `yaml`'s `stringify(obj, { lineWidth: 0 })`, so no `run:` line is folded. Then add each tag comment by a fixed text replace on its SHA line. The test compares parsed objects, so the serialiser's quoting and flow style don't matter.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/ci src/lifecycle/plan/finalize.ts test/lifecycle/ci-workflow.test.ts
git commit -m "feat(lifecycle): core CI workflow and a hygiene gate on every generated workflow"
```

### Task 7: The kit-managed CODEOWNERS block (after Plan 2 Tasks 1–2)

**Files:**
- Create: `src/lifecycle/codeowners.ts`
- Modify: `src/build/generators.ts` (one import line and one `codeownersGenerator` entry in the array literal)
- Test: `test/lifecycle/codeowners.test.ts`

**Interfaces:**
- Consumes: Task 1 (`upsertBlock`); `Generator`, `Config`, `Platform` (Plan 0); `parseSpec` (Plan 2 `src/spec/parse.ts`); `loadSpecs` (Plan 2 `src/spec/load.ts`); `homeLayout` (Plan 0 `src/core/layout.ts`).
- Produces:

```ts
export const OWNERS_PATH = '.izzy-ds/codeowners';   // project-owned: one owner per line; '#' starts a comment
export const CODEOWNERS_MARKER = 'izzy-ds';   // = Task 2's PROTECTED_KIT_BLOCKS entries for CODEOWNERS_CANDIDATES (a test asserts all three)
export const CODEOWNERS_CANDIDATES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;
export class OwnersError extends Error { readonly line: number; constructor(line: number, message: string) }
export function parseOwners(text: string): string[];   // each matches ^@[A-Za-z0-9-]+(\/[A-Za-z0-9._-]+)?$ or is an email
export const MAX_OWNERS = 50; export const MAX_OWNERS_CHARS = 65536;   // fix round 1: parseOwners throws OwnersError on the line that goes over
export interface SkippedImplementation { spec: string; platform: Platform; path: string }   // fix round 1
export function skippedNote(s: SkippedImplementation): string;   // fix round 1: the note naming the spec, platform and path
export function renderCodeownersBlock(input: { owners: string[]; implementations: string[]; consumer: boolean; skipped?: SkippedImplementation[] }): string;
  // throws on owners [] and on an implementation path holding * ? [ ] ! # or a backslash
export async function codeownersPath(root: string): Promise<string>;   // the first candidate that is a file (or symlink) with exactly that name, else '.github/CODEOWNERS'
export const NO_OWNERS_NOTE = 'set owners in .izzy-ds/codeowners to enable CODEOWNERS';
export async function codeownersSteps(root: string, config: Config, specFiles: { path: string; text: string }[], owners: string[]):
  Promise<{ steps: ApplyStep[]; notes: string[]; kitBlocks: Record<string, string> }>;
  // kitBlocks (round 8, R7-3): for the block key on codeownersPath(root), the existing block's content when it is the kit's
  // (isKitCodeownersBlock), otherwise the regenerated block, so finalizePlan marks a block holding anything else
  // needs-confirmation. The caller merges it into the draft's kitBlocks
export function isKitCodeownersBlock(content: string, config: Config, specFiles: { path: string; text: string }[], owners: string[]): boolean;
  // fix round 1: a block whose first line is '# izzy-ds sha256:<hex>' is the kit's exactly when the lines after it match
  // that digest, whatever the owners, specs or config are now. A block without that line (round 8, R7-3): every line is
  // '<pattern> <owners>' where <pattern> is one of the kit's patterns below (or a spec implementation path, escaped as
  // renderCodeownersBlock escapes it) and <owners> is exactly the configured owners joined by ' '. The same rule
  // codeownersSteps and the build generator use
  // used by sync (Task 9) and a consumer's init / adopt --home (Task 12). The caller passes the owners: parseOwners of OWNERS_PATH
  // (or of the planned --owners). With owners [] it returns { steps: [], notes: [NO_OWNERS_NOTE] } and writes no block
export const codeownersGenerator: Generator;   // name 'codeowners'
```

- GitHub's "About code owners" (verified) searches `.github/`, then the root, then `docs/`, and uses the first file it finds. Within a file, the last matching pattern wins, so a new block is appended at the end.
- The block's first line is `# izzy-ds sha256:<hex sha256 of the lines that follow, LF-joined>` (fix round 1). The rule above exists so a team's hand-added lines are never silently deleted, and a block izzy-ds wrote must stay replaceable after the owners change, a spec implementation is renamed or a platform is dropped; the digest gives both. A hand-added line breaks the digest: `build` refuses with the message below and `sync` asks.
- Each other block line is `<pattern> <owners joined by ' '>`, and there is always at least one owner: an ownerless line would clear ownership for its path, so `renderCodeownersBlock` throws on `owners: []` and nothing ever renders one. The patterns, in order:
  - `/tokens/`, `/specs/`, `/.izzy-ds/reviews/`, `/.izzy-ds/baseline.json`, `/.izzy-ds/config.json`
  - in a consumer, also `/.izzy-ds/home/`, `/PRODUCT.md`, `/DESIGN.md` and `/.impeccable/design.json`, the root copies
  - `/<path>` for every `implementations[p]` of a platform in `config.platforms`, sorted and de-duplicated
- A space in a path is escaped as `\ `. A path with a newline throws.
- Fix round 1: an implementation path holding any of `* ? [ ] ! #` or a backslash is never rendered: CODEOWNERS would read it as a glob (the block comes last, so `src/*` would take over every team line above it), `#` starts an inline comment, and GitHub's "About code owners" says escaping a pattern starting with `#` using `\` "doesn't work", so there is no `\#` escape. The path is skipped: `codeownersSteps` returns `skippedNote(...)` in its notes, and, because a `Generator` has no note channel, the block itself carries `# <skippedNote>` as a comment line after the patterns.
- Fix round 1: a CODEOWNERS that isn't valid UTF-8 is never rewritten: the generator throws `BuildError('<path>: is not valid UTF-8 text; not changed', { generator: 'codeowners', path })`; `codeownersSteps` doesn't judge the block from a lossy decode, and `finalizePlan`'s managed-block check refuses the step with the conflict `is not valid UTF-8 text; not changed`. A byte order mark is kept.
- The generator implements spec §7.6, where `build` regenerates the block:
  - It returns `[]` when `OWNERS_PATH` is absent or lists no owner. It also returns `[]` for role `consumer`, a defensive guard that `build` never reaches: the generator's `roles` is the default `['home']`, and the consumer's block comes from `sync`.
  - Otherwise it reads specs with `loadSpecs(root, homeLayout(config).specs)` and returns the whole CODEOWNERS file, with only the block replaced. An existing block that isn't the kit's (`isKitCodeownersBlock`: a line with another pattern, other owners or anything else, such as a team line a commit wrapped in the kit's markers) isn't replaced: the generator throws `BuildError(message, { generator: 'codeowners', path })` (Plan 1's `src/build/build-error.ts`; a `Generator` only returns files), with the message `<path>: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again` (rounds 8 and 9). `runBuild` throws before writing anything.
  - `codeownersSteps` parses each in-memory spec with `parseSpec` and skips any that throws, because Plan 2's spec stage reports those.

- [ ] **Step 1: Write the failing tests**

- Each `CODEOWNERS_CANDIDATES` path with `CODEOWNERS_MARKER` is an entry of Task 2's `PROTECTED_KIT_BLOCKS`.
- `parseOwners('@octo-org/design-system\n# comment\n')` returns `['@octo-org/design-system']`. The owner is a labelled test input. `octo` throws `OwnersError` with `line: 1`.
- `renderCodeownersBlock` gives the exact expected lines for a home and for a consumer. `Sources/My View.swift` becomes `/Sources/My\ View.swift`. `owners: []` throws.
- `codeownersSteps` for a consumer config, with the Button spec fixture and one spec text that `parseSpec` rejects (a test input) in `specFiles`, and owners `['@octo-org/design-system']`: one `managed-block` (marker `izzy-ds`) on `codeownersPath(root)` holding the consumer patterns and `/src/components/Button.tsx`, and nothing from the rejected spec. With owners `[]` it returns no steps and the note `set owners in .izzy-ds/codeowners to enable CODEOWNERS`.
- Using Plan 2's Button spec fixture (`test/fixtures/specs/components/button.md`) copied into a repo whose `.github/CODEOWNERS` holds team lines, the generator:
  - keeps the team lines byte-identical
  - appends a block that lists `/src/components/Button.tsx`
  - produces identical output when run again
  - returns `[]` without `OWNERS_PATH`, and `[]` when `OWNERS_PATH` holds only comments
  - with the kit's markers around a team line (`/secrets/ @octo-org/security`, a test input): `runBuild` rejects with that `BuildError` (`generator: 'codeowners'`, `path`) and CODEOWNERS stays byte-identical
- `isKitCodeownersBlock` is true for `renderCodeownersBlock`'s own output and false with one foreign pattern, one other owner, or an extra line; `codeownersSteps` over a block holding a team line returns `kitBlocks` with the regenerated block, so `finalizePlan` marks the step `needs-confirmation`.
- With only a root `CODEOWNERS`, `codeownersPath` picks it.
- Fix round 1: after the owners change, a spec implementation is renamed, or a platform is dropped, `build` succeeds and regenerates the signed block; a line hand-added under the digest is refused and CODEOWNERS stays byte-identical. `src/*` and `src/a#b.tsx` are left out with the note (and comment line); every one of `* ? [ ] ! #` and `\` throws in `renderCodeownersBlock`. A Latin-1 CODEOWNERS is refused byte-identical by `build` and by `finalizePlan` over `codeownersSteps`. A directory or a lower-case `.github/codeowners` is passed over. More than `MAX_OWNERS` owners or `MAX_OWNERS_CHARS` characters throws `OwnersError` on the line. Broken markers, a CRLF file and a root-only `CODEOWNERS` are covered for the generator and `codeownersSteps`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/codeowners.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement, and register `codeownersGenerator` in the `generators` array literal**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/codeowners.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/codeowners.ts src/build/generators.ts test/lifecycle/codeowners.test.ts
git commit -m "feat(lifecycle): regenerate the kit-managed CODEOWNERS block"
```

### Task 8: The home artifact and the consumer digest check (after Task 2, Plan 1 Tasks 3 and 9, Plan 2 Task 2)

**Files:**
- Create: `src/lifecycle/home/artifact.ts`
- Modify: `src/build/generators.ts` and `src/check/core-checks.ts`: one import line and one entry in each array literal (`homeArtifactGenerator`, `homeArtifactCheck`)
- Test: `test/lifecycle/artifact.test.ts`

**Interfaces:**
- Consumes: `generators`, `Generator`, `CoreCheck`, `CheckUnitResult` (Plan 0); `generateAll` (Plan 1 `src/build/run-build.ts`); `loadTokenSource` (Plan 1 `src/tokens/resolve.ts`); `homeLayout` (its `product`, `design` and `sidecar`), `HOME_DIR` (`'.izzy-ds/home'`) (Plan 0 `src/core/layout.ts`); `isRepoPath` (Plan 0 `safe-fs.ts`); `prettyJson` (Task 1); `kitVersion` (Task 2); `loadCompat`.
- Produces:

```ts
export const ARTIFACT_PATH = 'tokens-dist/artifact.json';
export interface HomeArtifact {
  version: 1; kit: string;                 // the izzy-ds version that built it
  tools: Record<string, string>;           // { 'style-dictionary': compat.tools['style-dictionary'] }
  generators: string[];                    // names of the generators whose output is included
  sourceCommit: string | null;             // HEAD the artifact was last regenerated on (rule below)
  inputsDigest: string;                    // sha256 of prettyJson(files)
  files: Record<string, string>;           // repo-relative path → 'sha256:<hex>'; never lists tokens-dist/artifact.json itself
}
export const ALLOWED_EXTENSIONS: readonly string[];   // ['.json', '.md', '.css', '.swift', '.kt', '.xml']
export class ArtifactError extends Error { readonly path: string; constructor(path: string, message: string) }
export function isAllowedArtifactPath(p: string): boolean;
export function parseArtifact(json: string): HomeArtifact;   // zod; throws ArtifactError
export const homeArtifactGenerator: Generator;               // name 'home-artifact'
export const homeArtifactCheck: CoreCheck;                   // name 'home-artifact', stage 'freshness'
```

- `isAllowedArtifactPath` is true only for a path that meets every one of these:
  - `isRepoPath` (Plan 0): relative POSIX, with no `..`, empty or `\` segments; and no control characters
  - no segment starting with `.`, except the exact path `.impeccable/design.json`
  - an extension in `ALLOWED_EXTENSIONS`
- The **generator** returns `[]` for role `consumer`, a defensive guard that `build` never reaches (its `roles` is the default `['home']`). Otherwise:
  1. Call `generateAll(root, config, generators.filter(g => g.name !== 'home-artifact' && g.name !== 'codeowners' && !(g.roles ?? ['home']).includes('consumer')))` in memory. This follows Plan 1's rule: never read another generator's file from disk. A generator whose `roles` include `'consumer'` (such as the web pseudo-locale) stays out: the consumer rebuilds its files itself and Plan 1's freshness check covers them. The outputs cover every platform in `config.outputs`, `tokens-dist/registry.json`, `DESIGN.md`, `.impeccable/design.json` and `specs/index.md`.
     The registry is hashed as `build` writes it, with the orphans step (`registryAsWritten` in `src/build/run-build.ts`, the one helper `runBuild`, `checkFreshness` and this generator share), so `files['tokens-dist/registry.json']` is the sha256 of the bytes on disk.
  2. Add `loadTokenSource(root).files` (the canonical token inputs, per Plan 1), every `specs/**/*.md`, and `PRODUCT.md`, all from disk. Each is a regular file with no executable bit at a plain path: a symlink (also a symlinked `specs/` folder or an entry below it) or a non-regular entry is an `ArtifactError` naming the path.
  3. A disallowed path throws `ArtifactError`, naming the generator and the path.
  4. Hash every file. `tokens-dist/artifact.json` can't list its own hash, so it is never in `files`: `sync` mirrors it by name and the check verifies it against `config.home.digest` instead.
- **`sourceCommit`:** reuse the committed `tokens-dist/artifact.json` value when its `files` equal the new map; otherwise use `git rev-parse HEAD`, or `null` outside git. A commit can't hold its own hash, and this keeps Plan 1's in-memory freshness rebuild stable.
- The **check** runs for role `consumer` only, as the single unit `core:freshness:home-artifact`. The two consumer freshness checks don't overlap: Plan 1's `freshness` check covers only the outputs of generators whose `roles` include `'consumer'` (such as the web pseudo-locale), and this check covers `HOME_DIR/**` and the root copies.
  - The outcome is `error`, never baselineable, when:
    - `<HOME_DIR>/tokens-dist/artifact.json` is missing, or its sha256 differs from `config.home.digest`. This is the only check on that file.
    - a listed file is missing or differs, or is reached through a symlink or a non-regular entry anywhere from `.izzy-ds` down (the same for the root copies)
    - `HOME_DIR` holds a file the artifact doesn't list, other than `tokens-dist/artifact.json`
    - one of the root copies that the artifact lists is missing at the repo root, or differs. The root copies are `homeLayout({ role: 'both' })`'s `product`, `design` and `sidecar` (`PRODUCT.md`, `DESIGN.md`, `.impeccable/design.json`).
  - The detail names up to 20 paths. Otherwise the outcome is `pass`.

- [ ] **Step 1: Write the failing tests**

Plan 1's `copyFixture('basic')` gives a real token source. Two stub generators are pushed into `generators` and removed in `afterEach`.
- The generator returns one `tokens-dist/artifact.json` that:
  - has sorted `files`, covering the stubs' outputs, every `loadTokenSource(...).files` path, `specs/` and `PRODUCT.md`
  - names both stubs in `generators`
  - has `kit === kitVersion()`
  - is byte-identical across two runs
- A committed artifact with equal `files` and `sourceCommit` `'a'.repeat(40)` keeps that value.
- A stub that outputs `tokens-dist/run.js` throws `ArtifactError` naming `tokens-dist/run.js`.
- `isAllowedArtifactPath` is true for `tokens-dist/registry.json` and `.impeccable/design.json`. It is false for `../x.json`, `tokens-dist/x.sh`, `tokens-dist/.hidden.json`, `tokens-dist\\a.json` and `tokens-dist//a.json`.
- The generated artifact's `files` has no `tokens-dist/artifact.json` key.
- The check is `pass` for a healthy mirror, which holds `<HOME_DIR>/tokens-dist/artifact.json` beside the listed files. It is `error` after one byte of a listed file changes, after an extra file is added, after the pinned digest changes, after one byte of `<HOME_DIR>/tokens-dist/artifact.json` changes, and after the root `DESIGN.md` copy is edited. It returns `[]` for role `home`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/artifact.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement, and register both in their array literals**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/artifact.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/home src/build/generators.ts src/check/core-checks.ts test/lifecycle/artifact.test.ts
git commit -m "feat(lifecycle): build the data-only home artifact and verify consumer copies"
```

### Task 9: `izzy-ds sync` — fetch the exact commit, verify, mirror and re-pin

**Files:**
- Create: `src/lifecycle/home/git.ts`, `src/lifecycle/home/sync.ts`, `src/cli/commands/sync.ts`
- Modify: `src/cli/program.ts`, `test/repo/hygiene.test.ts` (one `WRITE_ALLOWLIST` line for `src/lifecycle/home/git.ts`, Global Constraints)
- Test: `test/lifecycle/sync.test.ts`. The test builds its fixture homes in temp dirs with `git init`, `git commit` and `git tag`, from labelled test inputs.

**Interfaces:**
- Consumes: Tasks 2 (`cliCommand`), 3, 7 (`codeownersSteps`, `parseOwners`, `OWNERS_PATH`) and 8; `HomePin`, `loadConfig`, `homeLayout` (with `sidecar`), `HOME_DIR`, `loadRegistry` (Plan 0); `loadSpecs` (Plan 2).
- Produces:

```ts
// home/git.ts
export interface HomeSource { url: string; ref: string }
export function parseHomeSpec(spec: string): HomeSource;   // '<url>#<ref>'; throws PlanError('invalid')
export type GitRunner = (args: string[], opts: { cwd: string; protocol?: 'file' | 'https'; input?: Uint8Array }) => Promise<{ code: number; stdout: Uint8Array; stderr: string }>;   // fix round 1: protocol and input
export interface FetchedArtifact { commit: string; digest: string; artifact: HomeArtifact; files: Map<string, Uint8Array>; warnings?: string[] }
export async function fetchHomeArtifact(root: string, src: HomeSource, opts?: { expectCommit?: string; git?: GitRunner; maxFiles?: number; maxTotalBytes?: number }): Promise<FetchedArtifact>;
export async function listHomeTags(root: string, url: string, git?: GitRunner): Promise<string[]>;   // 'izzy-ds-home@*' tags
// home/sync.ts
export async function syncSteps(root: string, fetched: FetchedArtifact, config: Config, owners: string[]): Promise<{ steps: ApplyStep[]; notes: string[] }>;
  // the mirror, the root copies, the deletes and the CODEOWNERS block (rules below); never the pin
export function homePinStep(configText: string, pin: HomePin): ApplyStep;
  // the integrate on .izzy-ds/config.json that replaces the whole `home` with pin; only planSync uses it
export async function planSync(root: string, opts: { ref?: string; date: string }, deps?: { git?: GitRunner; pkgRoot?: string; env?: NodeJS.ProcessEnv }): Promise<Plan>;
```

- **`parseHomeSpec`** splits at the last `#`.
  - The URL follows Plan 0's `HomePin.url` rule: `https://`, or a relative path without `..`, resolved with `resolveInside`.
  - The ref must match `^[A-Za-z0-9][A-Za-z0-9._@/+-]*$`, with no `..` or `//` and no trailing `.lock`.
  - Anything starting with `-` is refused, so it can't turn into a git option.
- **`fetchHomeArtifact`** works in an `fs.mkdtemp` directory under `os.tmpdir()`, removed with `fs.rm` in `finally` (the `WRITE_ALLOWLIST` line for `git.ts`). Every git call carries the protocol `-c` flags from Global Constraints.
  1. `git init --bare -q <tmp>`.
  2. `git -C <tmp> fetch --depth=1 --no-tags -- <url> refs/tags/<ref>:refs/izzy/home`.
  3. `git -C <tmp> rev-parse --verify refs/izzy/home^{commit}`. If an `expectCommit` is given and differs, refuse with `tag <ref> moved: pinned <a>, now <b>`.
  4. `git -C <tmp> ls-tree -r -z --full-tree refs/izzy/home`. Nothing is checked out, so no filters or hooks run.
  5. `git -C <tmp> cat-file blob <sha>` reads `tokens-dist/artifact.json` and every file it lists.
     - Each must be a mode `100644` blob of at most 16 MiB, at an allowed path, with a matching sha256. `tokens-dist/artifact.json` itself must be a `100644` blob; it has no entry in `files` (Task 8).
     - Anything else is refused, naming the path: a symlink (`120000`), an executable (`100755`), a submodule (`160000`) or a missing entry.
  6. `digest = sha256(artifact.json bytes)`.
- **`listHomeTags`** runs `git <protocol -c flags> ls-remote --tags -- <url> 'refs/tags/izzy-ds-home@*'` in `root`. It returns the tag names without `refs/tags/`, drops peeled `^{}` lines, and sorts them by code point.
- **`planSync`** requires role `consumer`.
  - Without `--ref`, it uses the pinned `ref` with `expectCommit`, and requires `digest === pin.digest`.
  - With `--ref`, it takes the new commit and digest and shows them in the plan. The URL never changes.
  - Its steps are `syncSteps(root, fetched, config, owners)`, then `homePinStep(<config.json text>, { url, ref, commit, digest })`, in one transaction, so the whole pin updates atomically with the mirror (spec §9.4). `owners` is `parseOwners(<OWNERS_PATH text>)`, or `[]` when that file is absent. `syncSteps`' notes go into `plan.notes`.
  - It prints the plan summary and the next step `<cliCommand(root, config.packageDir)> apply`, never an unversioned `npx izzy-ds`.
- **`syncSteps`** produces, in this order:
  - generated `create`s at `<HOME_DIR>/<path>` for every listed file, plus `<HOME_DIR>/tokens-dist/artifact.json`, which is on sync's allowed list although the artifact can't list itself. This is Plan 0's `homeLayout` for consumers: the registry at `.izzy-ds/home/tokens-dist/registry.json`, and specs, foundations, PRODUCT.md, DESIGN.md, the sidecar and tokens under `.izzy-ds/home/`.
  - generated `create`s of the same bytes at the repo root, for the root copies (`homeLayout({ role: 'both' })`'s `product`, `design` and `sidecar`: `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json`) when the artifact lists them. impeccable's detector finds DESIGN.md and the sidecar by walking up from each scanned file, and its skill reads PRODUCT.md and DESIGN.md from the root. Without these copies a strict web consumer fails `not-run web:source:design-md` (Plan 4). A project file in the way of a root copy (it exists, differs, and isn't byte-equal to the `HOME_DIR` copy on disk, or it is a link or a folder) keeps its place: `syncSteps` leaves that `create` out and returns a note naming the file, so the rest of the plan applies (fix round 1). When `packageDir` isn't `.`, the same goes for `DESIGN.md` and `.impeccable/design.json` at `<packageDir>/` (`consumerCopies`, src/lifecycle/consumer-copies.ts), verified by `homeArtifactCheck` and allowed to `sync` by the ownership rules (PR #21 review).
  - a `delete` for each file under `HOME_DIR` that the new artifact doesn't list, other than `<HOME_DIR>/tokens-dist/artifact.json`, which is never deleted. A leftover is kept only when it is the same file on this disk (device and inode) as a listed path, which is how a case- or normalization-insensitive disk holds a home's case-only rename (fix round 1).
  - a `delete` for each root copy (and each copy at `<packageDir>/`) the new artifact no longer lists, when it equals `<HOME_DIR>/<path>` on disk (so a team's own file is never deleted)
  - the CODEOWNERS block from the artifact's specs, through `codeownersSteps(root, config, <the artifact's spec files>, owners)`. With no owners it adds no block and returns the note `set owners in .izzy-ds/codeowners to enable CODEOWNERS`. Its `kitBlocks` go into the draft (round 8, R7-3): an existing block that isn't the kit's by Task 7's line rule becomes a step marked `needs-confirmation`, and applying the sync plan goes through `planConfirmation` and Task 16's `ConfirmDeps` (`Type sync to apply this plan: `, or `--yes`; without a terminal, exit 2 with `izzy-ds sync would replace edited text in <path>; review the diff and re-run with --yes`). The planning run calls `recordPlan(root, plan)` before `writePlan` (Task 3, round 8b).
    - In a consumer the implementation paths come from the home's specs, and a home release must not silently change who approves a consumer's files (fix round 1). So an implementation path under `.github/` or `.izzy-ds/`, a CODEOWNERS host (`.github/CODEOWNERS`, `CODEOWNERS`, `docs/CODEOWNERS`) or a package manifest or lockfile (`package.json`, the npm, pnpm, Yarn and Bun lockfiles, `Package.swift`, `Package.resolved`, `Podfile`, `Podfile.lock`, `Cartfile`, the Gradle build and settings scripts, `gradle/libs.versions.toml`, at any depth, letter case ignored) is left out of the block, and each is listed as a note, the way an unrenderable path is.
    - The CODEOWNERS step is `needs-confirmation` whenever its set of implementation lines (every `<pattern> <owners>` line whose pattern isn't one of the kit's fixed patterns) differs from the block on disk, no block there yet included. A note lists the lines it adds and removes. New owners in `.izzy-ds/codeowners` re-render those lines, so they ask too.
  - It never plans the `home` pin. A consumer's `init` and `adopt --home` write the pin into the config they create (Task 12), so `syncSteps` serves both commands.

- [ ] **Step 1: Write the failing tests**

- Sync a consumer pinned to a fixture home's tag, whose tree holds a real artifact built by Task 8's generator. It plans creates for every listed file. After `apply`:
  - `loadRegistry(join(root, homeLayout(config).registryRoot))` and `loadSpecs(root, homeLayout(config).specs)` both read the mirror
  - the root `PRODUCT.md`, `DESIGN.md` and `.impeccable/design.json` are byte-identical to the home's
  - Task 8's check passes
- A consumer whose `.github/CODEOWNERS` has the kit's markers around a team line (with a planted manifest digest; test inputs): the sync plan's CODEOWNERS step is `needs-confirmation`, `applyCommand` without a TTY and `--yes` returns 2 with the sync message and leaves the file unchanged, and `--yes` applies it.
- With `.izzy-ds/codeowners` holding `@octo-org/design-system` (a test input), the applied consumer's `.github/CODEOWNERS` holds the `izzy-ds` block with the consumer patterns and the Button spec's implementation path. Without `.izzy-ds/codeowners`, no CODEOWNERS file is written and the plan notes `set owners in .izzy-ds/codeowners to enable CODEOWNERS`.
- A consumer that already has its own root `DESIGN.md` gets the `in the way` conflict. Its file is unchanged, and every other step still applies.
- `sync --ref izzy-ds-home@0.2.0` changes only `home` in config.json: `home.ref`, `home.commit` and `home.digest` differ, and `home.url` is unchanged.
- A file dropped from the new artifact gets a `delete`, and so does a root copy it no longer lists. `<HOME_DIR>/tokens-dist/artifact.json` never gets a `delete`.
- A second `sync` over the same, already applied home plans no steps at all: no `delete`, no `create` and no pin `integrate`.
- `listHomeTags` over a fake `GitRunner` whose stdout lists `refs/tags/izzy-ds-home@0.1.0`, `refs/tags/izzy-ds-home@0.2.0` and `refs/tags/izzy-ds-home@0.2.0^{}` (test inputs) returns `['izzy-ds-home@0.1.0', 'izzy-ds-home@0.2.0']`.
- `syncCommand`'s output names `<cliCommand(...)> apply` and doesn't match `/npx izzy-ds(?!@\d)/`.
- Hostile homes (Review Focus 4). Each refuses with an error naming the path, and leaves the consumer tree unchanged. The trees are built with `git hash-object -w` and `git update-index --add --cacheinfo <mode>,<sha>,<path>`, so symlink and executable entries exist on Windows too:
  - the artifact lists a symlink
  - it lists a file committed with mode `100755`
  - it lists a path that is a submodule entry (mode `160000`)
  - it lists `tokens-dist/x.sh` or `../x.json`
  - a listed digest is wrong
  - the tag was force-moved to another commit after pinning (`tag … moved`)
  - the spec is `-u/x#v1` or `https://h/x#-c`
  - the URL is `http://h/x` or `file:///x`
- The fake `GitRunner` records every call. Each call carries the protocol `-c` flags, each call that carries a URL (`fetch`, `ls-remote`) puts `--` before it, and none uses `checkout`.
- `planSync` in a home throws `PlanError('invalid')`: `sync is for consumer repositories`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/sync.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`syncCommand` calls `planSync` with `createdAt: planningTime(io)`, then Task 2's `recordPlan(root, plan)` and only then `writePlan` (Task 3, round 8b: a stop part way through writing the plan leaves a temp name the sweep derives from the recorded digest), then prints the plan summary and the next step from `cliCommand`.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/sync.test.ts test/repo/hygiene.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/home src/cli test/lifecycle/sync.test.ts test/repo/hygiene.test.ts
git commit -m "feat(lifecycle): sync a verified, data-only home artifact by commit and digest"
```

**As built (Task 9).**
- The default `GitRunner` is `remoteGit` in `src/check/git.ts`: the same git, `HARDENED` flags and environment as every other call, with the environment `remoteGitEnv` makes. It returns stdout as bytes and the exit status, and stops a call past 10 minutes or 64 MiB of output. Fix round 1:
  - Each call allows only the protocol it needs: `file` for a call that reaches a local home, `https` for one that reaches a URL, none for the rest. The caller passes it (`opts.protocol`); `GIT_ALLOW_PROTOCOL` is set to it alone (the empty value every other call gets overrides `protocol.<name>.allow`), and the flags are `protocolFlags(<it>)`: `-c protocol.allow=never` then `-c protocol.<it>.allow=always`. This narrows Global Constraints' flags per call.
  - A local home (a path) is fetched or listed only by a git with upload-pack's lazy-fetch fix: 2.45.1, or the 2.39.4, 2.40.2, 2.41.1, 2.42.2, 2.43.4 and 2.44.1 backports (git commit 7b70e9e, checked against git's repository and release notes). Before it, a repository's own config could make upload-pack run a command through a lazy fetch (CVE-2024-32004), and only an empty `GIT_ALLOW_PROTOCOL` stopped that on older gits. Any other git is refused with a message naming the version needed.
  - No credential prompt: `GIT_TERMINAL_PROMPT=0` for git's own, and `GCM_INTERACTIVE=never` for Git Credential Manager. `GIT_ASKPASS` and `SSH_ASKPASS` stay as the environment has them: they are the developer's or CI's own (design §7.2), and may supply a token without asking. A credential helper that answers without prompting, and an `http.extraHeader` token, keep working too.
  - The repository-selecting `GIT_*` variables are removed, and every call on the scratch repository names it with `--git-dir=<scratch>`, never `-C` (discovery, which `safe.bareRepository=explicit` refuses). Every scratch call carries `-c maintenance.auto=false -c gc.auto=0` and the fetch `--no-auto-maintenance`, so no detached `git maintenance` writes into the folder while it is read or removed. The folder is removed with `fs.rm` retries in `finally`; a removal that still fails is a warning naming the folder (a plan note, or appended to the refusal's message), never the outcome.
  - `listHomeTags` keeps only `refs/tags/izzy-ds-home@<version>` with no `/` in the version: ls-remote matches a pattern against the end of a ref name.
- The scratch repository is made with `--template=` and every call carries `-c core.hooksPath=<scratch>/no-hooks`, a folder that doesn't exist, so neither a template's hooks nor a global `core.hooksPath` runs while the fetch updates its ref. `ls-tree` lists the fetched commit itself.
- Every fetched file must also be UTF-8 text (a plan's `create` holds text), and no two listed paths (nor one and `tokens-dist/artifact.json`) may differ only in letter case or Unicode form.
- What a fetch may cost is bounded (fix round 1). `fetchHomeArtifact(root, src, { expectCommit?, git?, maxFiles?, maxTotalBytes? })`; the caps default to `MAX_HOME_FILES` (10,000) and `MAX_HOME_TOTAL_BYTES` (32 MiB, what a plan's JSON can hold once escaped), and a larger value is taken as the default. Each call names the scratch repository's remote `izzy-home`, with its URL as `-c remote.izzy-home.url=<url>`: a filtered fetch registers a promisor remote, and git refuses one named by a path that starts with `/`. The steps:
  1. `fetch --no-auto-maintenance --filter=blob:none --depth=1 --no-tags -- izzy-home refs/tags/<ref>:refs/izzy/home`: the commit and its trees, no blob. A server that ignores the filter sends every blob of the tree. A local home's upload-pack reads only that repository's own config, where `uploadpack.allowFilter` is off by default; git clears `-c` values for a local transport. So the scratch folder is measured, and the home is refused once it is past the total cap, with a message that says to allow filters there.
  2. `rev-parse` (the moved-tag check), then `ls-tree -r -z --full-tree <commit>` without sizes. Each path's mode is checked before any blob is fetched.
  3. `tokens-dist/artifact.json`'s blob, then the listed files' blobs, each set the same way: `cat-file --batch-check` on the ids; a fetch of the missing ones by id (`fetch --no-write-fetch-head --recurse-submodules=no --filter=blob:none --stdin -- izzy-home`, the ids on stdin, the way git's own lazy fetch asks); the folder measured again against the cap plus pack overhead; `--batch-check` again, each size at most 16 MiB and all together at most the total cap; then one `cat-file --batch` reads the set, each header checked against the id, type and size `--batch-check` gave. More than `maxFiles` listed files is refused, naming the count, before any of them is fetched.
- A failed git call reports git's first `fatal:` or `error:` line, so a warning printed before it (a server ignoring the filter) never hides the reason.
- A ref must also pass Plan 0's `config.home.ref` rule (`isGitRef`, now exported with `isHomeUrl`), since it is pinned there: `+` and a component starting with `.` are refused. `planSync` parses the re-pinned config before planning it, so a commit `config.home.commit` can't hold (a SHA-256 home) is refused too.
- `syncSteps` also returns `kitBlocks` (for the draft). A symlink or other non-plain entry under `HOME_DIR` (or a symlinked `.izzy-ds` or `HOME_DIR`) is a `PlanError` naming it, and so is whatever the file system refuses while sync reads the consumer's tree (`EACCES`, `ELOOP`, …), with the path and the error code, so sync exits 2 instead of crashing.
- A team's own root copy is left out of the plan with a note (fix round 1, above), so the plan has no conflict for it. `syncCommand` exits 1 for a plan with conflicts, 0 for one it can apply, 2 for an error. `planSync` takes `deps.env` and passes it to `finalizePlan`, so the planning gates read the same per-user folder `recordPlan` writes to.

### Task 10: The read-only `adopt` scan and adoption report

**Files:**
- Create: `src/lifecycle/adopt/scan.ts`
- Test: `test/lifecycle/scan.test.ts`

**Interfaces:**
- Consumes: `Adapter.detect`, `Adapter.scan`, `ScanSection`, `ImportedValue` (Plan 0); `markdownInline` (Plan 0 `escape.ts`); Task 1's test helpers (`readTree`, `lifecycleStub`).
- Produces:

```ts
export const REPORT_PATH = '.izzy-ds/adoption-report.md';
export interface ScanResult {
  platforms: Platform[]; sections: ScanSection[];
  product: boolean; design: { present: boolean; values: ImportedValue[] };   // DESIGN.md frontmatter values, with file 'DESIGN.md'
}
export async function runScan(root: string, adapters: readonly Adapter[]): Promise<ScanResult>;   // read-only
export function renderAdoptionReport(scan: ScanResult, version: string, date: string, cli: string): string;
  // cli: the printed izzy-ds prefix from Task 2's cliCommand (Task 13 passes it), e.g. 'npx izzy-ds@0.1.0'
```

- The report's sections, in order:
  1. `# izzy-ds adoption report`, then `Generated by izzy-ds <version> on <YYYY-MM-DD>. This scan changed nothing else.`
  2. `## Platforms`
  3. `## Product and design files`
  4. `## Raw values per file`, a table with columns File | Platform | Colors | Dimensions | Other
  5. one `## <platform>` section per adapter, holding its `markdown` verbatim. Spec §9.2 step 1 also asks where tokens live today, the i18n setup and existing accessibility tests. Only the adapter can see those, so they are the contract for each adapter's `scan().markdown` (Plans 4–6); Plan 3 doesn't invent them.
  6. `## Not checked (unsupported styling)`, from `unsupported` (spec §7.1a)
  7. `## Next steps`: `<cli> adopt --propose`
- DESIGN.md frontmatter values are read with `yaml` from the schema groups `colors`, `typography`, `rounded`, `spacing` and `components`. This is how an existing DESIGN.md is merged, never overwritten (spec §9.2).

- [ ] **Step 1: Write the failing tests**

The DESIGN.md fixture is a labelled test input that uses IZZY's real `#0a0b10` and `#f5c542` from spec §10.
- With `lifecycleStub('web', { detect: true, scan: { values: [{ type: 'color', value: '#0a0b10', file: 'src/a.css' }] } })` and `lifecycleStub('ios')` (test inputs), `runScan` returns only web's section.
- With the DESIGN.md fixture, `scan.design` is `{ present: true, values }`, and `values` holds `#0a0b10` and `#f5c542`, each with `type: 'color'` and `file: 'DESIGN.md'`. Without a DESIGN.md it is `{ present: false, values: [] }`.
- `scan.product` is `true` with a `PRODUCT.md` and `false` without one.
- `renderAdoptionReport` has the headings in order, and escapes paths: a test path containing `|` stays in one table cell. Given `cli` `npx izzy-ds@9.9.9`, its next step reads `npx izzy-ds@9.9.9 adopt --propose`.
- `readTree` is identical before and after `runScan`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/scan.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/scan.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt test/lifecycle
git commit -m "feat(lifecycle): read-only adoption scan and report"
```

### Task 11: Proposals — clustering, the visual approval page and the DTCG writer

**Files:**
- Create: `src/lifecycle/adopt/proposal.ts`, `src/lifecycle/adopt/page.ts`, `src/lifecycle/adopt/dtcg.ts`
- Modify: `package.json` (`culori` 4.0.2; dev `@types/culori` 4.0.1)
- Test: `test/lifecycle/proposal.test.ts`, `test/lifecycle/dtcg.test.ts`

**Interfaces:**
- Consumes:
  - Plan 0: `ImportedValue`, `DtcgType`, `GeneratedFile`, `isValidTokenName`, `xmlText`, `xmlAttr`, `cssString`, `STANDARD_TOKENS`, `StandardToken`, `standardMatch` and `requiredStandardTokens` (`src/core/standard-tokens.ts`)
  - Task 10: `ScanResult`
  - Plan 1: `RESOLVER_PATH`, `APPEARANCES` and `Appearance` (`src/tokens/resolver.ts`); `TOKEN_EXTENSION` and `RESERVED_SEGMENTS` (`src/tokens/dtcg.ts`); `ALIASES_PATH` (`src/tokens/aliases.ts`); `EXPECTED_DIR` (`src/tokens/expected-output.ts`); `CONTRAST_PATH` (`src/tokens/contrast.ts`)
  - Task 1: `prettyJson`
- Produces:

```ts
// proposal.ts
export const PROPOSAL_PATH = '.izzy-ds/adoption/proposal.json';
export const PAGE_PATH = '.izzy-ds/adoption/proposal.html';
export type ProposalSection = 'palette' | 'type' | 'spacing' | 'radius' | 'unclassified';
export interface ProposalMember { type: DtcgType; value: string; file: string; line?: number; name?: string; platform: Platform | 'design-md' }
export function scanMembers(scan: ScanResult): ProposalMember[];
  // every ImportedValue as a member, fields copied as they are: each scan.sections[i].values entry with platform sections[i].platform,
  // in section order, then each scan.design.values entry with platform 'design-md'
export interface ProposalCluster {
  id: string;                          // '<kind>:<representative>', stable across runs and unique in a proposal; a colour's is `color:#rrggbb`, or `color:#rrggbbaa` when translucent
  kind: 'color' | 'dimension' | 'fontFamily' | 'fontWeight' | 'typography' | 'other';
  section: ProposalSection; representative: string; members: ProposalMember[];
  proposedName: string | null;         // colours: a palette slot 'palette.*'; others: any token name
  standardName: string | null;         // the standard name (Plan 0 standardMatch: a STANDARD_TOKENS name, or a STANDARD_GROUPS prefix + its separator + one segment)
                                       // the members' own names clearly point to; null when none or ambiguous
  tier: 'primitive' | 'semantic';      // colours are always 'primitive'; others default to 'semantic'
  approved: boolean; skip: boolean;
}
export interface Proposal {
  version: 1; name: string | null; brand: string | null;   // resolver name and brand context
  clusters: ProposalCluster[]; unparsed: ProposalMember[];
  appearances: Partial<Record<Appearance, Record<string, string>>>;   // semantic colour token → palette slot
}
export function clusterValues(values: ProposalMember[], opts?: { colorRadius?: number }): Proposal;
export function mergeProposal(fresh: Proposal, existing: Proposal | null): Proposal;   // keeps names, tiers, approvals, brand and appearances; standardName always from fresh
export function suggestName(member: ProposalMember, kind: ProposalCluster['kind']): string | null;
export function standardNameFor(members: ProposalMember[], kind: ProposalCluster['kind']): string | null;
export function unmappedRequired(p: Proposal, platforms: readonly Platform[]): string[];
  // names of Plan 0's requiredStandardTokens(platforms) that the proposal doesn't map yet, sorted
export function parseProposal(json: string): Proposal;   // zod strictObject; throws PlanError('invalid')
export const PROPOSAL_KEYS: readonly (keyof Proposal)[];        // every key, each declared `as const satisfies readonly (keyof X)[]`,
export const CLUSTER_KEYS: readonly (keyof ProposalCluster)[];  // with a type-level check that no key of X is missing;
export const MEMBER_KEYS: readonly (keyof ProposalMember)[];    // Task 18's test reads them
// page.ts
export function renderApprovalPage(p: Proposal, platforms: readonly Platform[]): string;
// dtcg.ts
export const TOKENS_LAYOUT: { foundation: 'tokens/foundation/imported.tokens.json'; brand: (b: string) => string; appearance: (a: Appearance) => string };
export function assertApproved(p: Proposal): void;   // throws PlanError('invalid') listing every problem
export function writeTokenSource(p: Proposal, opts?: { prefix?: string }): { files: GeneratedFile[]; notes: string[] };   // notes go into plan.notes (Task 12); `prefix` is the config prefix
export function expectedTestFile(cases: { brand: string; appearance: string; tokens: Record<string, unknown> }[]): GeneratedFile;   // EXPECTED_DIR/core.json
export function contrastFile(semanticColors: string[]): GeneratedFile | null;   // CONTRAST_PATH, or null when no pair can be derived
```

- **Kind.** A cluster's `kind` comes from its members' `type`: `color`, `dimension`, `fontFamily`, `fontWeight` and `typography` map to themselves, and every other `DtcgType` to `other`. A cluster never mixes types.
- **Clustering.** Colours are parsed with culori `parse` (API checked in Context7 `/evercoder/culori`).
  - **Colours:** take distinct values by count, highest first. Each joins the first cluster whose representative is within `differenceEuclidean('oklab', [1, 1, 1, 1])` ≤ `colorRadius`, or starts a new cluster. Alpha counts in the distance like the other channels (the default weights ignore it), so a translucent colour never merges into its opaque one. `colorRadius` must be finite and greater than 0, or `clusterValues` throws `PlanError('invalid')`.
    - The default radius, 0.02, is a starting value for the proposal, not a perceptual claim. The approval page is where the decision is made.
    - The representative is the most frequent member, as `formatHex` when it fits sRGB (`#rrggbbaa`, `formatHex8`, when its alpha is below 1), so a colour cluster's id is `color:#rrggbb` or `color:#rrggbbaa`. Clusters whose formatted representatives are equal are one cluster (one 8-bit step near black spans more than the radius), so an id is unique.
  - **Dimensions** are normalised to px into exact-value clusters. `rem` is multiplied by 16, the browser's initial root size. `pt`, `dp` and `sp` convert 1:1, because DTCG `dimension` allows only `px` or `rem` (Format 2025.10 §8.2) and Plan 1's transforms map px to pt, dp and sp. Any other unit goes to `unparsed`.
  - **Font families** cluster on their lowercase name without quotes; a quoted family is read whole (a comma inside quotes does not split it), and an unbalanced quote goes to `unparsed`. Weights and typography values cluster on exact values.
  - Anything that culori or the unit parser rejects goes to `unparsed`.
- **Section**, from the member's `name`:
  - `/font|text|type|heading|body|title|caption|label/i` → `type`
  - `/radius|round|corner/i` → `radius`
  - `/space|spacing|gap|gutter|margin|padding|inset|stack|inline/i` → `spacing`
  - a colour cluster is always `palette`, whatever its members' names say, and the name rules above apply to every other kind
  - a `fontFamily`, `fontWeight` or `typography` cluster whose names match no rule → `type`
  - everything else → `unclassified`
- **`suggestName`:**
  - A colour gets `palette.<rest>`, so `--color-accent` becomes `palette.accent`.
  - Other kinds: `--a-b-c` becomes `a.b-c`, a `/` path such as `space/inline/md` becomes `space.inline.md`, and camelCase becomes kebab-case under the kind's group.
  - A colour name drops everything up to and including a `color`, `colour`, `colors` or `colours` segment (DESIGN.md names its colours `colors.<x>`).
  - The result is `null` when it is invalid, has fewer than two segments, or contains a `RESERVED_SEGMENTS` entry. A member name over 256 characters gets no suggested and no standard name.
- **Standard names** (Plan 0's `STANDARD_TOKENS` and `STANDARD_GROUPS`, the kit's vocabulary, matched only through Plan 0's `standardMatch`):
  - `standardNameFor` splits each member's `name` into lowercase segments at `-`, `_`, `/`, `.` and camelCase boundaries, so `--izzy-color-text-default` gives `izzy,color,text,default`, `Color.textDefault` gives `color,text,default` and `DsColor.textDefault` gives `ds,color,text,default`.
  - The member's candidates, tried in this order until one gives a match that counts: its segments joined with `.`; the same with the last two segments joined with `-` instead (a hyphenated size variant: `typography,body,lg` gives `typography.body-lg`); then both again without the first segment, once, for a one-segment project prefix such as `izzy` or `ds`. So `--izzy-typography-body` gives `typography.body` and `--izzy-typography-body-lg` gives `typography.body-lg`. Nothing shorter is tried, so there is no suffix matching.
  - A match from a hyphen-joined candidate counts only when it is a `STANDARD_TOKENS` token (`color.text.on-action`) or a group whose `separator` is `-` (`typography.body-lg`). So `--space-inline-md-x` matches nothing: its hyphen-joined candidate `space.inline.md-x` would be a member of `space.inline`, whose separator is `.`.
  - `standardMatch` takes an exact `STANDARD_TOKENS` name first, then a `STANDARD_GROUPS` prefix plus its `separator` plus exactly one segment (`.` for `space.inline.md`, `-` for `typography.body-lg`). A token match gives the token's name. A group match gives the candidate itself, e.g. `space.inline.md` from the group `space.inline`.
  - A match counts only when its `type` (the token's or the group's) fits the cluster: `color` for kind `color`, `typography` for kind `typography`, `dimension` for kind `dimension`. No other kind ever matches.
  - The result is the single name matched across all members, or `null` when there is none or more than one. That is what "the role is clear" means; nothing is guessed from values.
  - `clusterValues` sets `standardName` on every cluster. A non-colour cluster's `proposedName` defaults to its `standardName` when that is set, else to `suggestName`. A colour cluster keeps its `palette.*` slot, because colours are primitives here: its `standardName` is shown on the page as the suggested semantic mapping, and the developer records it in `appearances`.
  - `unmappedRequired` lists the name of each of Plan 0's `requiredStandardTokens(platforms)` that is neither a key of some mapped appearance (colours) nor the `proposedName` of a cluster that isn't skipped (other types). It is information for the developer, not an `assertApproved` problem: izzy-ds never invents a value to fill a gap. After setup, `doctor` reports required names missing from the registry (Task 22).
- **The page** is static HTML, with no scripts and no external resources. Every text goes through `xmlText` or `xmlAttr`.
  - Colours appear only as `formatHex` output, in `style="background:#rrggbb"`. Sizes appear only as numbers.
  - Font samples use `font-family: <cssString(family)>`. The sample text is the token's own value and name, so there is no invented copy.
  - There is one section per `ProposalSection`, plus `Appearances` (each mapping) and `Unparsed`, each with counts and source files.
  - Each cluster with a `standardName` shows it beside the proposed name.
  - A `Required standard names not mapped yet` section lists `unmappedRequired(p, platforms)`, one name per line with its `purpose` from `STANDARD_TOKENS`, or the line `All required standard names are mapped.` `platforms` are the scanned platforms (Task 13).
- **`assertApproved`** lists every problem in one error:
  - `brand` is not a valid context name (`^[a-z][a-z0-9-]*$`) or is a Windows device name (`con`, `nul`, `com1`, …: `tokens/brands/<brand>.tokens.json` must pass `isKitAuthoredPath`), or `name` is empty
  - a cluster is neither approved nor skipped
  - a name is invalid, has fewer than two segments, uses a reserved segment, or is a duplicate
  - a colour name doesn't start with `palette.`, or a non-colour name starts with `palette.` or `color.`
  - no appearance is mapped, or the mapped appearances' keys differ (a semantic token must exist in every permutation). A dark-only or light-only project is valid: izzy-ds never requires a second appearance and never invents one. Message for an appearance with no mapping: `appearance <a> maps no colours; design it with the developer (izzy-ds never invents values)`.
  - an appearance target isn't an approved palette slot
- **`writeTokenSource`** follows Plan 1's resolver profile and file layout:
  - `TOKENS_LAYOUT.brand(brand)` holds the palette slots, with group tier `primitive`.
  - `TOKENS_LAYOUT.appearance(a)` holds each `appearances[a]` entry as `{palette.…}`, with group tier `semantic`.
  - `TOKENS_LAYOUT.foundation` holds every approved non-colour token, each with its own `$extensions[TOKEN_EXTENSION].tier`.
  - Colour `$value`s are `{ colorSpace: 'srgb', components, alpha?, hex }`. `oklch` and `display-p3` inputs keep their own space (Color Module 2025.10), and `hex` is always 6 digits.
  - `RESOLVER_PATH` gets `{ "version": "2025.10", "name": <name>, "sets": { "foundation": { "sources": [{ "$ref": "foundation/imported.tokens.json" }] } }, "modifiers": { "brand": { "contexts": { <brand>: [{ "$ref": "brands/<brand>.tokens.json" }] }, "default": <brand> }, "appearance": { "contexts": { <one entry per mapped appearance> }, "default": <the default appearance> } }, "resolutionOrder": [{ "$ref": "#/sets/foundation" }, { "$ref": "#/modifiers/brand" }, { "$ref": "#/modifiers/appearance" }] }`. Its `$ref`s are relative to `tokens/` (spec §9.6, Plan 1).
  - The default appearance is `light` when it's mapped, else the first mapped one in `APPEARANCES` order. So a dark-only project gets `"default": "dark"`.
  - `ALIASES_PATH` (spec §5.4) gets `{ "version": 1, "web": { "<--css-name>": "<token>" } }`.
    - A web member's `--name` maps to its own token when that token is semantic.
    - For a palette slot, it maps to the first semantic colour, sorted by code point, that targets the slot in the default appearance.
    - Names that can only reach a primitive are not aliased, because Plan 1 rejects aliases to primitives. A name carried by several clusters is aliased when any of them reaches a semantic token (two passes: first the targets, then the notes), and each name that reaches none adds the note `<--css-name> maps only to the primitive <slot>; no alias written`.
    - With `opts.prefix`, every alias whose name equals a token's generated web name (`platformNames(name, type, prefix).web`) is left out, because the generated CSS already defines it and Plan 1's `buildRegistry` refuses the clash. The note is `<--css-name> is already defined by the generated CSS (prefix <prefix>); no alias written`.
  - The output ends with `expectedTestFile` and `contrastFile`, both built from the appearances. When `contrastFile` returns `null`, the note `declare tokens/contrast.json pairs by hand` is added.
- **`expectedTestFile`** has one case per brand × mapped appearance. It pins the semantic colours whose second segment is `text`, `surface`, `action` or `focus` (all semantic colours when none match), as `#rrggbb`, or `#rrggbbaa` when alpha < 1 (Plan 1 Task 11).
- **`contrastFile`** pairs, all with `use: "body"`:
  - every `color.text.<x>`, where `<x>` doesn't start with `on-`, with every `color.surface.<y>`
  - every `color.text.on-<z>` with every `color.<z>.<w>`

  With no pairs it returns `null`, and `writeTokenSource` (or Task 12's `planSetup`, when it builds the file for an existing token source) adds the note `declare tokens/contrast.json pairs by hand`.

- [ ] **Step 1: Write the failing tests**

Test inputs are labelled. Colours use IZZY's real `#0a0b10` and `#f5c542` (spec §10), plus `#0b0b11` as a test input.

`proposal.test.ts`:
- `scanMembers` on a stub `ScanResult` holding a web colour `#0a0b10`, a web dimension `16px` and an iOS font family `Inter`, plus a DESIGN.md colour `#f5c542` (test inputs), gives four members with those types, `platform` `web`, `web`, `ios` and `design-md`. `clusterValues` of them puts the three web/iOS values in a `color`, a `dimension` and a `fontFamily` cluster.
- `#0a0b10` and `#0b0b11` share a cluster, and `#f5c542` is separate.
- `1rem` and `16px` share the cluster `dimension:16px`. `12dp` becomes `dimension:12px`. `50%` goes to `unparsed`.
- `suggestName`: `--color-accent` gives `palette.accent` for a colour, `--space-inline-md` gives `space.inline-md`, and `--x` gives `null`.
- `mergeProposal` keeps an existing `proposedName`, `tier`, `approved` and `appearances` for matching ids. An existing cluster's `standardName` of `'radius.sm'` is replaced by the fresh one, `'radius.control'`.
- `parseProposal` round-trips a proposal from `clusterValues`, and throws `PlanError('invalid')` on an unknown key and on a cluster without `kind`.
- Standard names (member names are test inputs):
  - A dimension cluster whose member is `--radius-control` gets `standardName: 'radius.control'` and `proposedName: 'radius.control'`.
  - A colour cluster with members `--izzy-color-text-default` and `Color.textDefault` gets `standardName: 'color.text.default'`, and its `proposedName` still starts with `palette.`.
  - A colour cluster with members `--color-text-default` and `--color-focus-ring` gets `standardName: null` (ambiguous), and so does a member `--brand-teal`.
  - A dimension member named `--color-text-default` gets `null`, because the type doesn't fit.
  - Group matches: a dimension member `--space-inline-md` gets `standardName: 'space.inline.md'` (group `space.inline`), and a typography member `--izzy-typography-body-lg` gets `typography.body-lg` (group `typography.body`, separator `-`, with the prefix `izzy` dropped). `--space-inline-md-x` gets `null`: the dotted candidate `space.inline.md.x` has one segment too many, and the hyphen-joined `space.inline.md-x` doesn't count, because `space.inline`'s separator is `.`.
  - No suffix matching: a colour member `--app-izzy-color-text-default` gets `null`, since only one leading segment is ever dropped.
- `unmappedRequired`, on a proposal whose `light` appearance maps `color.text.default` and which has a `radius.control` cluster, with platforms `['web']`, returns the other 6 required colours, `typography.body` and `size.target.web`. Skipping the `radius.control` cluster adds `radius.control`.
- The page shows each cluster's `standardName`, and its `Required standard names not mapped yet` section lists exactly `unmappedRequired`'s names. With every required name mapped, it shows `All required standard names are mapped.`
- The page has no `<script` and no `http`. A test name `</style><script>` appears escaped, and every `background:` value matches `#[0-9a-f]{6}`.

`dtcg.test.ts`:
- An approved proposal (brand `izzy`, light and dark mapping `color.text.default` and `color.surface.default`) writes the resolver, foundation, brand, two appearance files, `tokens/tests/core.json` and `tokens/contrast.json`.
- Copied into a temp repo with a valid Plan 0 config, the result passes Plan 1's `loadTokenSource`. `color.text.default` resolves to the light palette slot's hex in `izzy/light`.
- A dark-only proposal, with IZZY's real dark values from spec §10 as test inputs, writes one appearance file, `"default": "dark"` in the resolver, and one expected-output case. It also passes `loadTokenSource`.
- Every token carries its tier, and `aliases.json` maps a web member's `--name` to a semantic token only. A web member whose palette slot no semantic colour targets gets no alias, and `notes` names it.
- `writeTokenSource` on a proposal whose appearances map only `color.action.primary` has `notes` containing `declare tokens/contrast.json pairs by hand`, and no `tokens/contrast.json` file.
- `assertApproved` lists, in one error: unapproved ids, a duplicate name, `palette.constructor`, a colour named `color.x`, and a `dark` mapping that lacks a key `light` has. A proposal with no appearance mapped is refused.
- `contrastFile(['color.action.primary'])` is `null`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/proposal.test.ts test/lifecycle/dtcg.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/proposal.test.ts test/lifecycle/dtcg.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt test/lifecycle package.json package-lock.json
git commit -m "feat(lifecycle): cluster raw values, render the approval page, write DTCG"
```

### Task 12: `izzy-ds init` — wire, then set up

**Files:**
- Create: `src/lifecycle/defaults.ts`, `src/lifecycle/wire/product-facts.ts`, `src/lifecycle/wire/wire.ts`, `src/lifecycle/setup.ts`, `src/lifecycle/foundations.ts`, `src/cli/commands/init.ts`
- Create: `templates/foundations/color.md`, `typography.md`, `spacing.md`, `motion.md`, `elevation.md`, `accessibility.md`, `i18n.md`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/init.test.ts`

**Interfaces:**
- Consumes:
  - Task 1 (`upsertBlock`, `lifecycleStub` in tests), Tasks 2–9 and 11, in particular `kitVersion`, `localCli` and `cliCommand` (Task 2), `parseOwners`, `OwnersError` and `OWNERS_PATH` (Task 7), and `fetchHomeArtifact`, `parseHomeSpec` and `syncSteps` (Task 9)
  - Plan 0: `Adapter.installSteps`, `InstallContext` (with `packageManager` and `plannedFiles`), `PlatformConfig`, `Config` (with `packageDir`), `HomePin`, `parseConfig`, `expandRepoGlobs`, `STANDARD_TOKENS`, `StandardToken`, `STANDARD_GROUPS` and `StandardGroup` (`src/core/standard-tokens.ts`), `markdownInline`
  - Plan 1: `loadTokenSource`, `RESOLVER_PATH`
  - Plan 2: `templates/specs/component.md` and `pattern.md`
- Produces:

```ts
// foundations.ts
export const FOUNDATIONS = ['color', 'typography', 'spacing', 'motion', 'elevation', 'accessibility', 'i18n'] as const;   // spec §6.1
export type Foundation = (typeof FOUNDATIONS)[number];
export const FOUNDATION_PREFIXES: Record<Foundation, readonly string[]>;   // token-name prefixes each file lists (below)
export function standardTokensFor(f: Foundation, outputs: readonly Platform[]): StandardToken[];
export function standardGroupsFor(f: Foundation): StandardGroup[];   // the STANDARD_GROUPS whose prefix belongs to f
export async function foundationSteps(root: string, config: Config, pkgRoot?: string): Promise<ApplyStep[]>;
  // project creates for each absent specs/foundations/<f>.md, from <pkgRoot>/templates/foundations/; pkgRoot default: packageRoot()
// defaults.ts — proposed globs, from what exists on disk; Plans 4–6 own them and may correct them
export async function proposePlatformConfig(root: string, p: Platform, level: Level, packageDir?: string): Promise<PlatformConfig>;   // packageDir default '.' (Task 12 fix round 1)
// wire/product-facts.ts
export const PRODUCT_FACTS_MARKER = 'izzy-ds-product';   // = Task 2's REGENERATED_KIT_BLOCKS entry { path: 'PRODUCT.md', marker: 'izzy-ds-product' };
                                                         // productFactsBlock(config) goes into kitBlocks (round 8, R7-8)
export function localeDirection(tag: string): 'ltr' | 'rtl';
export function productFactsBlock(config: Config): string;
// wire/wire.ts
export interface WireOptions { date: string; agents?: AgentId[]; platforms?: Platform[]; packageDir?: string }   // packageDir: config's when one exists, else this, else '.'
export async function planWire(root: string, command: 'init' | 'adopt', opts: WireOptions, deps: { adapters: readonly Adapter[]; pkgRoot?: string }): Promise<Plan>;
// setup.ts
export interface SetupOptions {
  date: string; mode: 'init' | 'adopt'; role: Config['role']; locales: string[]; sourceLocale: string; a11y: 'AA' | 'AAA';
  prefix?: string; owners?: string[]; home?: string; outputs?: Platform[]; agents?: AgentId[]; platforms?: Platform[];
  packageDir?: string;   // written to config.packageDir; default '.'
}
export async function planSetup(root: string, opts: SetupOptions, deps: { adapters: readonly Adapter[]; git?: GitRunner; pkgRoot?: string }): Promise<Plan>;
export async function plannedContents(root: string, steps: readonly ApplyStep[]): Promise<Map<string, string>>;   // fills Plan 0's InstallContext.plannedFiles
```

- **`planWire`** covers spec §9.1 step 2. It calls `detectPackageManager(root, packageDir)`, which sets `plan.packageManager` and `plan.packageDir` (its errors become `PlanError('invalid')` and return code 2), then plans these steps in order:
  1. `skillSteps`
  2. `agentsSteps`
  3. `gitignoreStep`
  4. `devDependencyStep(<packageDir>/package.json text, kitVersion(deps.pkgRoot), packageDir)`. When it returns a `Conflict`, that goes into `plan.conflicts` and step 5 is still planned.
  5. `installStep(pm, packageDir)`
  6. `impeccableInstall`

  Its `hooks` are impeccable's listings. Agents default to those detected, or `['claude-code','codex']` when none is found. Its `next` lines are printed after the plan is applied, when its own steps 4–5 have installed izzy-ds at that version, so they name `<cli>` = `localCli(packageDir)`:
  - `Run /impeccable init to write PRODUCT.md (platforms, locales, accessibility level). Skip this in a consumer repository: PRODUCT.md comes from its home.`
  - `Set up the brand: keep an existing tokens/ source, or write .izzy-ds/adoption/proposal.json and run <cli> init --page for the developer to approve.`
  - `Then run <cli> init --scaffold --agents <agents> --role <home|consumer|both> --locales <locale,locale> --source-locale <locale> --a11y <AA|AAA>, with the locales, the source locale and the accessibility level PRODUCT.md records, and the role: home for the repository that holds the design system, consumer for one that uses a home's (it adds --home <url>#<ref>), both for one that is both (see the izzy-ds skill's init playbook).` When `packageDir` isn't `.`, the line reads `<cli> init --scaffold --package-dir <dir> --agents …`, and an explicit `--platforms` follows `--agents`. The required flags and their placeholders come from `SCAFFOLD_REQUIRED` (`src/lifecycle/scaffold-flags.ts`), the list `init --scaffold` checks, so the line never hides a required flag (guide finding 2).
- **`planSetup`** covers spec §9.1 step 4 and §9.2. In a home or `both` repo it requires `PRODUCT.md`, or throws `PlanError('invalid')`: `run /impeccable init first`. A consumer gets its PRODUCT.md from `sync`. It calls `detectPackageManager(root, opts.packageDir ?? '.')` (errors return 2), which sets `plan.packageManager` and `plan.packageDir`. `opts.owners`, when given, goes through `parseOwners` (one owner per line); an `OwnersError` becomes `PlanError('invalid')` naming the owner. For a consumer it then fetches once, `fetched = fetchHomeArtifact(root, parseHomeSpec(opts.home))`, and steps 1, 2 and 9 use that one result. Then it plans:
  1. A `create` for `.izzy-ds/config.json`, built through `parseConfig`:
     - Every scope is `strict` for `init` and `observe` for `adopt`.
     - For a consumer, `home` is `{ url, ref, commit: fetched.commit, digest: fetched.digest }`, with `url` and `ref` from `--home`. The pin goes into the config in this same step, because Plan 0's `parseConfig` requires `home` for a consumer: the config parses at every step of the plan, and no later step edits it. (Only `sync` plans a pin `integrate`, through Task 9's `homePinStep`.)
     - `packageDir` is `opts.packageDir ?? '.'`.
     - `prefix` defaults to the `<packageDir>/package.json` name without its scope, lowercased, with non-alphanumerics removed.
     - `platforms` come from `proposePlatformConfig(root, p, level, packageDir)`.
     - `outputs` is `[]` for a consumer. For home and both it is the built platforms plus `--outputs` (Plan 0 requires `outputs` ⊇ `platforms`).
  2. For home and both, the token source:
     - If `RESOLVER_PATH` exists, add `expectedTestFile` and `contrastFile` only where they're absent. They're built from `loadTokenSource(root).set`, pinning each matching semantic colour's resolved DTCG value in every permutation. When `contrastFile` returns `null` there, the plan notes `declare tokens/contrast.json pairs by hand`.
     - Otherwise, `writeTokenSource` on an approved `PROPOSAL_PATH`. Its `files` become project `create`s, and its `notes` go into `plan.notes`. `planSetup` calls `writeTokenSource(proposal, { prefix: config.prefix })`, so an alias named like a generated web name is left out.
     - With neither, it throws with guidance.

     For a consumer, this step is instead the `create`s of `syncSteps(root, fetched, config, owners)`: the mirror under `.izzy-ds/home/**` and the root copies. A first mirror has nothing to delete. They come before the adapters so that step 4 sees them in `plannedFiles`. The CODEOWNERS block of the same `syncSteps` result is step 9.
  3. Kit copies of `<pkgRoot>/templates/specs/component.md` and `pattern.md` at `.izzy-ds/templates/specs/`, with `source` `templates/specs/<file>`. For home and both, also `foundationSteps(root, config, pkgRoot)`: the foundations scaffold below.
  4. Every adapter's `installSteps({ root, config, mode, packageManager: pm, plannedFiles })` for the chosen platforms, `pm` being the detected package manager (Plan 0's `InstallContext.packageManager`).
     - `plannedFiles` (Plan 0's `InstallContext.plannedFiles`) is `plannedContents(root, <every step planned before this adapter>)`. It is recomputed for each adapter, so it also holds earlier adapters' steps. It includes step 2's files: a home's `tokens/**` from an approved proposal, or a consumer's mirror under `.izzy-ds/home/**`. So Plan 5's iOS installer can read the planned resolver or brand index during `init --scaffold` and `adopt --home` before either is on disk.
     - Their `set-platform-config` patches are folded into step 1's config contents, through `mergePlatformPatch` and the adapter's `optionsSchema`, so the diff shows one finished config.
     - Their other steps are kept in order.
     - > **2026-12-15, Plan 5 Task 10 review H19.** A `run` step an adapter marks `afterBuild: true` (Plan 0's `PlanStep`;
       > iOS marks its `xcodebuild -resolvePackageDependencies`, which reads the DSTokens package the build writes) is taken
       > out of the adapter's list and pushed right after step 10's build run, in the adapter's order and then the adapters'
       > order. A consumer plans no build, so there a marked run keeps its place. An unmarked run (the web adapter's
       > package-manager install) keeps its place. The mark is the planner's to read and never reaches the plan; `update`
       > (no build run) only drops it, and `planLevelChange` keeps no run at all.
     - A thrown error, such as Plan 5's `IosInstallError`, becomes `PlanError('invalid')` with the message `<platform>: <message>`, and the command returns 2 with that line.
  5. `ciWorkflowStep(pm, packageDir)`, the core workflow. The adapters' steps carry their platform workflows, which use `ciInstallSteps(pm, packageDir)` (Task 6) for the install.
  6. `OWNERS_PATH`, a project `create` of the parsed owners one per line, when `owners` is given.
  7. A `hookConfigStep(agent, current, packageDir)`, with its `izzyHookListing(agent, packageDir)` in `hooks`, for each of `claude-code` and `codex` that is in `opts.agents`. The default is the detected agents, or both when none is detected. Cursor has no izzy-ds hook (spec §8). A `Conflict` from it goes into `plan.conflicts`.
  8. For home and both, the `PRODUCT_FACTS_MARKER` block in `PRODUCT.md`.
  9. For a consumer, the CODEOWNERS block from step 2's `syncSteps` result, built with `owners` (`opts.owners`, else `[]`). With no owners it is absent, and the plan notes `set owners in .izzy-ds/codeowners to enable CODEOWNERS`.
  10. For home and both, the `run` step `['izzy-ds','build']`, which writes the outputs, DESIGN.md frontmatter, sidecar, index, CODEOWNERS block and artifact.

  Its `next` lines:
  - For home and both only: `Draft the decisions in specs/foundations/*.md (color, typography, spacing, motion, elevation, accessibility, i18n) with the developer. Each file names the standard tokens it covers; their values are designed with the developer, never filled in by izzy-ds.`
  - `In Codex, open /hooks and approve the izzy-ds and impeccable hooks.`
  - `Turn on "Require review from Code Owners" in branch protection, so CODEOWNERS can block a merge (otherwise it only requests reviewers).`
  - `Build Button through the full loop on every platform, starting from its spec: copy .izzy-ds/templates/specs/component.md to specs/components/button.md and fill it in with the developer.`

  No line names a command that isn't built or a playbook that isn't written (guide finding 3): the `trust` line returns with Task 17, the new-component playbook pointer with Task 18.
- **`plannedContents`** replays the given steps in order into a map of repo-relative path → contents, the result each step would leave:
  - a `create` gives its `contents`, and an `integrate` its `after`
  - a `managed-block` gives `upsertBlock(<the map's text for the path, else its disk text, else ''>, path, marker, block)`. A `BlockError` leaves the path out, and `finalizePlan` reports that conflict.
  - `delete`, `run` and `set-platform-config` add nothing. Only a managed block's host file is read from disk.
- **The foundations scaffold** (spec §6.1, §9.1 step 4) names Plan 0's standard tokens and never carries a value:
  - `foundationSteps` plans a project-owned `create` of `specs/foundations/<f>.md` for each foundation whose file is absent; an existing file is left out of the plan, not reported as a conflict.
  - Each file is `templates/foundations/<f>.md` with its line `<!-- izzy-ds:standard-tokens -->` replaced by one line per `standardTokensFor(f, config.outputs)` entry: ``- `<name>` (<type>, required|optional): <markdownInline(purpose)>``. With no entries, the line reads `No standard tokens for this foundation; list the project's own here.`
  - Groups are listed in prose only, never as entry lines. When `standardGroupsFor(f)` is non-empty, one sentence follows the entries: ``Open groups, where the prefix, its separator and any one more segment make a standard name: `<prefix><separator>*`, `<prefix><separator>*`.`` For spacing that is `space.inline.*`, `space.stack.*` and `space.inset.*`; for typography it is `typography.display-*`, `typography.headline-*`, `typography.title-*`, `typography.body-*`, `typography.label-*` and `typography.eyebrow-*`.
  - The templates hold a title and a `## Decisions` section that says the decisions are written with the developer. They hold no values, so the values are left for the design step.
  - `FOUNDATION_PREFIXES` decides where each standard name and each group prefix goes, by whole-segment prefix: color `['color']`, typography `['typography']`, spacing `['space', 'radius', 'size.control', 'size.nav']`, motion `['motion']`, elevation `[]`, accessibility `['focus', 'size.target']`, i18n `[]`. A name goes to the first foundation in `FOUNDATIONS` order whose prefix matches, so `color.focus.ring` is listed under color.
  - `standardTokensFor` keeps `size.target.<p>` only for `p` in `outputs` (Plan 0's rule).
- **`proposePlatformConfig`** proposes only globs that match existing files: `expandRepoGlobs(root, [glob])` is non-empty, the same expansion the check uses later. Every glob it proposes passes Plan 0's config validation (Task 4's `isPosixGlob`): no `.` segment, no `..`, no absolute alternative, so the config it writes always parses. `generated` is `['tokens-dist/**']`, and `gaps` is `[]`. When `packageDir` isn't `.`, every web candidate below, `.storybook` included, is prefixed with `<packageDir>/` (Task 12 fix round 1), since a monorepo's web app lives under its package folder; the ios and android candidates already start with `**`.
  - **web:**
    - `source`: `['src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}']`
    - `components`: `['src/components/**/*.{tsx,jsx,vue,svelte,astro}']`
    - `galleries`: `['src/**/<component>.stories.{ts,tsx,js,jsx}', '.storybook/**']`, only when `.storybook/` exists. `.storybook/**` is a shared gallery glob (Storybook's default config dir; Plan 4 Task 15 step 6 writes `posix.join(packageDir, configDir) + '/**'` for the configured dir). The Storybook config (`main`, `preview`, the kit decorator) renders every story, so the dependency graph treats it, and its import closure, as a web global input (Plan 2 Task 5).
    - `translations`: whichever of `src/i18n/**/*.json`, `src/locales/**/*.json`, `locales/**/*.json` and `public/locales/**/*.json` match
  - **ios:** `source` `['**/*.swift']`; `translations` `['**/*.xcstrings']`.
  - **android:** `source` `['**/src/main/**/*.kt']`; `translations` `['**/src/main/res/values*/strings.xml']`.
  - Every other glob is `[]`.
- **The product-facts block** (spec §4.1):

```markdown
izzy-ds settings, generated from `.izzy-ds/config.json` (change them there):

- Accessibility: WCAG 2.2 <AA|AAA>
- Locales: <locales joined by ', '> (source: <sourceLocale>)
- Right-to-left locales: <rtl tags joined by ', ', or 'none'>
```

- `localeDirection` uses `Intl.Locale.prototype.getTextInfo()` when it exists, and the `textInfo` getter otherwise. On Node 22.23.0, `new Intl.Locale('ar').textInfo` is `{ direction: 'rtl' }`, and `getTextInfo` is undefined.
- **CLI:**
  - `init [--agents a,b] [--platforms p,q] [--package-dir <dir>]` calls `planWire`.
  - `init --scaffold --role <home|consumer|both> --locales <l,…> --source-locale <l> --a11y <AA|AAA> [--prefix] [--owners] [--home <url>#<ref>] [--outputs] [--package-dir <dir>]` calls `planSetup` with `mode: 'init'`.
  - `init --page` renders `PAGE_PATH` from `PROPOSAL_PATH`, with `detectPlatforms` (Task 4) as the page's platforms.
  - Every planner gets `createdAt: planningTime(io)`.
  - **Protected kit blocks** (Task 2, round 7: derive, don't trust). The draft carries `kitBlocks` with the kit's current text for each `PROTECTED_KIT_BLOCKS` pair it writes (`agentsBlock(pkgRoot)`, `@AGENTS.md`, `codeownersSteps`' block). A block the kit creates fresh, where no markers existed, needs no confirmation. One that replaces existing `izzy-ds` markers whose content isn't that text, such as team text a commit wrapped in markers, or text that only matches a manifest digest, becomes a step marked `confirm: 'needs-confirmation'`. Applying the plan then goes through `planConfirmation` and Task 16's `ConfirmDeps`:
    - on a terminal, `confirm('Type init to apply this plan: ')` must return `init`; any other answer returns 1 and writes nothing;
    - `--yes` skips the prompt;
    - without a terminal and without `--yes`, it exits 2 with `izzy-ds init would replace edited text in <path>; review the diff and re-run with --yes`.
    The planning run prints the re-rendered diff of the marked steps (`renderPlanDiff`).
  - A planning run calls Task 2's `recordPlan(root, plan)` right before `writePlan` (round 8: `apply` refuses a plan this user didn't make; Task 3, round 8b: a stop part way through writing the plan then leaves a temp name the sweep derives from the recorded digest), then prints `Plan written to .izzy-ds/plan.json (<n> steps, <m> conflicts). Show .izzy-ds/plan.diff to the developer; after approval run <cli> apply.` and returns 0, or 1 when the plan lists conflicts, as `sync` does (PR #21 review: `apply` refuses such a plan until they are resolved). Its draft's `kitBlocks` holds every regenerated kit block it writes: `agentsBlock(pkgRoot)`, `@AGENTS.md`, `gitignoreBlock()`, `productFactsBlock(config)` and the CODEOWNERS block (Task 7's line rule). `<cli>` is `cliCommand(root, packageDir)`: before the wire plan is applied, `npx izzy-ds@<kitVersion()>`; afterwards `<packageDir>/node_modules/.bin/izzy-ds`. A missing required flag returns 2, naming the flag.

- [ ] **Step 1: Write the failing tests**

- Pre-existing `izzy-ds` markers around team text in root `AGENTS.md` (a test input): the `init` plan's AGENTS.md step is marked `needs-confirmation`; `initCommand`/`applyCommand` with `fakeIO` and a stub `ConfirmDeps` without a TTY return 2 with `izzy-ds init would replace edited text in AGENTS.md; review the diff and re-run with --yes` and leave the file unchanged; `--yes`, or the TTY answer `init`, applies it. A fresh AGENTS.md block (no markers before) applies with no prompt.
All use `lifecycleStub`, a fake `GitRunner`, `fakeIO`, and Plan 1's `copyFixture('basic')` where a token source is needed. Before each `planSetup` test on the fixture, the test deletes the fixture's `.izzy-ds/config.json` and writes a `PRODUCT.md` (a test input), so the config `create` isn't a conflict and the PRODUCT.md rule passes.
- `planWire`:
  - its steps are in the order above, and the last is the exact impeccable `run`
  - `hooks` has 5 entries for claude and codex, and `next` has the three lines, naming `./node_modules/.bin/izzy-ds init --page` and `./node_modules/.bin/izzy-ds init --scaffold`
  - a `package.json` with `izzy-ds` under `dependencies` puts the devDependency `Conflict` in `plan.conflicts`, and the install step is still planned
  - with `pnpm-lock.yaml` and a `packageManager` field, the step before it is `['pnpm','install']`
  - with `--package-dir web` and only `web/package-lock.json`, the devDependency step is on `web/package.json`, the install step is `['npm','--prefix','web','install']`, and `plan.packageDir` is `'web'`
  - a repo with no lockfile returns 2, with the no-lockfile message
- Printed commands (Global Constraints). `initCommand` in a repo without `node_modules/izzy-ds` prints `npx --prefix=/ izzy-ds@<kitVersion()> --root <the real root> apply --plan <digest>`. With `node_modules/izzy-ds/package.json` at `kitVersion()` it prints `./node_modules/.bin/izzy-ds apply --plan <digest>`, and with `--package-dir web` and `web/node_modules/izzy-ds/package.json` at `kitVersion()` it prints `web/node_modules/.bin/izzy-ds apply --plan <digest>` (Codex re-check R4-1: the apply names the plan whose diff was read, and refuses any other). No stdout, stderr, `next` or `notes` line in any test of this file matches `/npx izzy-ds(?!@\d)/`.
- `planSetup` in a `both` repo without `PRODUCT.md` throws `PlanError('invalid')` with `run /impeccable init first`.
- `planSetup` with `mode: 'init'`, role `both`, on the fixture source:
  - the config is created with every scope `strict` and `outputs` equal to the built platforms
  - `tokens/tests/core.json` and `tokens/contrast.json` aren't planned, because the fixture has them
  - the two templates (each with its `source`), the stub's install steps, the core workflow, the owners file, both hook configs and the product-facts block are all present
  - with the fixture's `tokens/tests/core.json` and `tokens/contrast.json` deleted first, both are planned as `create`s built from `loadTokenSource`
  - with `agents: ['claude-code']`, the only hook config step is on `.claude/settings.json`, and `hooks` has no codex entry
  - `initCommand` with `--owners octo` returns 2, and its stderr names `octo`
  - the stub's `installSteps` receives `packageManager: 'npm'` for a `package-lock.json` repo
  - the seven `specs/foundations/*.md` are planned as project `create`s. `color.md` lists every `color.*` `STANDARD_TOKENS` name, each standard name appears in exactly one file, and `elevation.md` has the no-standard-tokens line. Each `STANDARD_GROUPS` prefix appears as `<prefix><separator>*` in exactly one file's open-groups sentence and on no `- ` entry line, so `spacing.md` names `space.inline.*`, `motion.md` names `motion.duration.*` and `typography.md` names `typography.body-*` (the typography groups use `-*`). With `outputs: ['web']`, `accessibility.md` lists `size.target.web` and not `size.target.ios`. A pre-existing `specs/foundations/color.md` stays out of the plan, and a consumer gets no foundations steps
  - with `packageDir: 'web'`, the created config has `"packageDir": "web"`
  - a stub `set-platform-config` patch with `translations: ['src/locales/*.json']` appears in the created config, not as a separate step
  - a stub `installSteps` that throws `new Error('no Xcode project found')` for `ios` makes `initCommand` return 2, with stderr `ios: no Xcode project found`
  - the last step is `['izzy-ds','build']`
- With `mode: 'adopt'`, every level is `observe`.
- With no tokens and no proposal, it throws with the guidance message. With an approved proposal, it plans the files from `writeTokenSource`, and its notes are in `plan.notes`.
- A consumer with `--home <fixture>#izzy-ds-home@0.1.0` and no `PRODUCT.md` plans the mirror and the root copies, with `outputs: []`, no product-facts block and no `build` run. The mirror's `create`s come before the stub's install steps. The created config's `home` equals the fetched `{ url, ref, commit, digest }`, and no step is an `integrate` on `.izzy-ds/config.json`.
- The consumer config parses at every step: replaying that plan's steps with `plannedContents` one prefix at a time, every `.izzy-ds/config.json` value in the map parses with Plan 0's `parseConfig`.
- That consumer without `owners` has no CODEOWNERS step and the note `set owners in .izzy-ds/codeowners to enable CODEOWNERS`. With `owners: ['@octo-org/design-system']` it has the block, after the stub's install steps.
- Planned files reach the adapters before they exist on disk. A stub `installSteps` records `ctx.plannedFiles` and whether each path it looks up exists on disk while it runs:
  - with an approved proposal and no `tokens/`, `plannedFiles.get(RESOLVER_PATH)` equals the resolver contents `writeTokenSource` plans, and `tokens/izzy-ds.resolver.json` is absent on disk
  - for the consumer above, `plannedFiles.get('.izzy-ds/home/tokens-dist/registry.json')` equals the fixture home's registry text, and the file is absent on disk
  - with two stub adapters, the second one's `plannedFiles` holds the first one's `create`
- `plannedContents` over a `create`, an `integrate` and a `managed-block` on an existing `AGENTS.md` maps them to the `contents`, the `after`, and the file's text with the block inserted. A `managed-block` over unbalanced markers is left out.
- `proposePlatformConfig('web')` on a repo with `src/locales/en.json` and no `.storybook/` gives `translations: ['src/locales/**/*.json']` and `galleries: []`. With `.storybook/main.ts` and `src/components/Button.stories.tsx` added, `galleries` is `['src/**/<component>.stories.{ts,tsx,js,jsx}', '.storybook/**']`, and the config with it parses.
- `localeDirection` gives `ar` and `he` as `rtl`, and `fr` as `ltr`. The product-facts block for `['en','fr','ar']` reads `Right-to-left locales: ar`.
- Applying the wire plan with a fake runner, then writing the same plan again and applying it, gives `'already-applied'` the second time.
- `initCommand` with `--scaffold` and no `--locales` returns 2, and its stderr names `--locales`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/init.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle src/cli templates/foundations test/lifecycle
git commit -m "feat(lifecycle): izzy-ds init wires agents and plans the project setup"
```

### Task 13: `izzy-ds adopt` — scan, propose, import, consumer setup and lowering levels (after Plan 2 Task 8)

**Files:**
- Create: `src/lifecycle/adopt/levels.ts`, `src/cli/commands/adopt.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/adopt.test.ts`

**Interfaces:**
- Consumes: Task 2 (`cliCommand`); Tasks 10–12, including `scanMembers` (Task 11); `LevelChange`, `Scope`, `Level` (Plan 0); `REASON` (Plan 2 `src/check/baseline.ts`).
- Produces:

```ts
export async function planLevelChange(root: string, change: { scope: Scope; to: Level; reason: string; date: string }, deps?: { pkgRoot?: string }): Promise<Plan>;
```

- Each phase is one flag, and two phase flags return 2. Every planner gets `createdAt: planningTime(io)`, and every printed command goes through `cliCommand` (Global Constraints):
  - `adopt` alone: `runScan`, writes only `REPORT_PATH` (rendered with `cli` = `cliCommand(root, packageDir)`), and prints `Read .izzy-ds/adoption-report.md, then run <cli> adopt --propose` (spec §9.2 step 1).
  - `adopt --wire [--agents] [--platforms] [--package-dir]`: `planWire(root, 'adopt', …)`.
  - `adopt --propose`: `runScan`, then `clusterValues(scanMembers(scan))`, then `mergeProposal` with any existing proposal. It writes `PROPOSAL_PATH` and `PAGE_PATH` (rendered with `scan.platforms`, so the unmapped required names cover only those platforms' `size.target.<p>`) and prints the page's absolute path.
  - `adopt --import <the scaffold flags>`: `planSetup` with `mode: 'adopt'`.
  - `adopt --home <url>#<ref> <flags>`: the same with role `consumer`.
  - `adopt --level <scope>=<level> --reason "<who>: <why>"`: `planLevelChange`.
- `planLevelChange` makes one `integrate` on config.json. It changes the level and appends `{ scope, from, to, reason, date }` to `levelChanges`.
  - Every level change, raising or lowering, requires a `reason` matching Plan 2's `REASON`, `<who decided>: <why>` (spec §7.1), and records it in `levelChanges` (Plan 0's `LevelChange.reason` is required). A missing or malformed `--reason` returns 2 naming `--reason`.
  - The same level gives an empty plan.
  - **SwiftLint severity follows the level.** When the scope is `ios`, the plan also regenerates the kit-managed `.izzy-ds/ios/swiftlint.yml` (Plan 5 Task 10 step 3: `severity: warning` at `observe` and `baseline`, `severity: error` at `strict`). `planLevelChange` calls the ios adapter's `installSteps({ root, config: <the config with platforms.ios.level set to change.to>, mode: 'adopt', packageManager, plannedFiles })` and keeps only the kit `create` whose path is `.izzy-ds/ios/swiftlint.yml`. Finalisation (Task 2) keeps it as a replacement when the file's digest still equals its manifest digest, and reports a collision when the team hand-edited it. Its `base` and manifest entry are updated like any kit file. No other install step is kept, so no `run` or project file changes.
  - Raising, with a valid reason, throws `PlanError('invalid')`: `raising a level needs the readiness check (Task 23)`. Task 23 replaces this.
  - **Protected kit blocks** (Task 2, round 7: derive, don't trust). The draft carries `kitBlocks` with the kit's current text for each `PROTECTED_KIT_BLOCKS` pair it writes (`agentsBlock(pkgRoot)`, `@AGENTS.md`, `codeownersSteps`' block). A block the kit creates fresh, where no markers existed, needs no confirmation. One that replaces existing `izzy-ds` markers whose content isn't that text, such as team text a commit wrapped in markers, or text that only matches a manifest digest, becomes a step marked `confirm: 'needs-confirmation'`. Applying the plan then goes through `planConfirmation` and Task 16's `ConfirmDeps`:
    - on a terminal, `confirm('Type adopt to apply this plan: ')` must return `adopt`; any other answer returns 1 and writes nothing;
    - `--yes` skips the prompt;
    - without a terminal and without `--yes`, it exits 2 with `izzy-ds adopt would replace edited text in <path>; review the diff and re-run with --yes`.
    The planning run prints the re-rendered diff of the marked steps (`renderPlanDiff`).

- [ ] **Step 1: Write the failing tests**

- Pre-existing `izzy-ds` markers around team text in root `AGENTS.md` (a test input): the `adopt` plan's AGENTS.md step is marked `needs-confirmation`; `adoptCommand`/`applyCommand` with `fakeIO` and a stub `ConfirmDeps` without a TTY return 2 with `izzy-ds adopt would replace edited text in AGENTS.md; review the diff and re-run with --yes` and leave the file unchanged; `--yes`, or the TTY answer `adopt`, applies it. A fresh AGENTS.md block (no markers before) applies with no prompt.
- `adopt` with no flags writes only `REPORT_PATH`, and every other file is unchanged.
- `--propose` writes the proposal and the page. After a name is approved in the JSON, running it again keeps that name.
- `--import` plans the config at `observe`.
- `--level ios=observe --reason "Sergey: emulator job flaky this week"`, on a platform at `baseline`, plans exactly the level change and the `levelChanges` diff. The reason is a test input.
- No `--reason`, or `--reason "because"`, returns 2.
- `--level ios=baseline --reason "Sergey: emulator job flaky this week"` on an `ios` platform at `observe`, with the kit `.izzy-ds/ios/swiftlint.yml` as `swiftlintConfigYaml('warning')` (a stub ios adapter, `installSteps` returning the matching `create`s): the plan's steps are exactly the config `integrate` and no `create` for it, because the content is unchanged. Lowering `ios` from `strict` to `baseline` (test input: the kit file holds the `error` severity and matches the manifest digest) plans exactly the config `integrate` and a kit `create` of `.izzy-ds/ios/swiftlint.yml` whose `contents` equal `swiftlintConfigYaml('warning')`: seven `severity: warning` lines, no `severity: error`. A level change on `web` plans no `.izzy-ds/ios/` step and never calls the ios adapter's `installSteps`.
- `--level ios=strict` without `--reason` returns 2 naming `--reason`. With `--reason "Sergey: baseline is empty"` (a test input) it returns 2 with the Task 23 message.
- `--home <fixture>#izzy-ds-home@0.1.0 --locales en --source-locale en --a11y AA` plans a consumer config at `observe` whose `home` is the fetched pin, plus the mirror (a fake `GitRunner`).
- The report's next step and the printed line name `npx --prefix=/ izzy-ds@<kitVersion()> --root <the real root> adopt --propose` in a repo without `node_modules/izzy-ds`, and no output matches `/npx izzy-ds(?!@\d)/`.
- Two phase flags return 2.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/adopt.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Every plan the command writes goes through Task 2's `recordPlan(root, plan)` first and only then `writePlan`, as in Task 12 (Task 3, round 8b).

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/adopt.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt src/cli test/lifecycle/adopt.test.ts
git commit -m "feat(lifecycle): izzy-ds adopt phases and recorded level changes"
```

### Task 14: `izzy-ds update`

**Files:**
- Create: `src/lifecycle/update.ts`, `src/cli/commands/update.ts`
- Modify: `src/cli/program.ts`, `package.json` (`semver` 7.8.5; dev `@types/semver` 7.8.0), `src/cli/commands/apply.ts` (the confirmation, shared with Task 16)
- Test: `test/lifecycle/update.test.ts`

**Interfaces:**
- Consumes: Tasks 2–7 and 12 (including `kitVersion`, `devDependencyStep`, `installStep`, `detectPackageManager`, `installedImpeccableVersion`, `impeccableInstall`, `plannedContents`); `loadCompat`.
- Produces: `export async function planUpdate(root: string, opts: { date: string }, deps: { adapters: readonly Adapter[]; pkgRoot?: string }): Promise<Plan>;`

- **Rules** (spec §9.3, §9.5, §12):
  - If `semver.lt(kitVersion(pkgRoot), manifest.kit)`, throw `PlanError('invalid')`: `installed izzy-ds <a> is older than the one that set up this repo (<b>)`.
  - Rebuild every kit artifact from the current config:
    - skill copies, for agents whose `SKILL_DIRS` are in the manifest
    - the spec-template copies
    - the AGENTS, CLAUDE, `.gitignore` and product-facts blocks
    - the CI workflow
    - hook entries, for the `HOOK_HOSTS` files that exist
    - each adapter's `installSteps` with `mode: 'adopt'`, the detected `packageManager`, and `plannedFiles` from `plannedContents` (Task 12) over the steps planned before it, keeping only kit `create`s, `managed-block`s, `integrate`s on `DEPENDENCY_MANIFESTS`, and `run`s that pass the allowlist
  - Other integration edits, including `set-platform-config`, are dropped with the note `already applied at setup; update never re-applies integration edits`. The config is the team's after setup.
  - A manifest file that is no longer produced gets a `delete`.
  - When `checkImpeccableRecord` reports drift or unrecorded for a chosen agent, add the impeccable `run` and its listings (the pin is the installer's version, not the bundle's: the bundle on disk is compared with what the manifest recorded).
  - Re-plan the izzy-ds devDependency: `devDependencyStep(<packageDir>/package.json text, kitVersion(pkgRoot), config.packageDir)`. In a repo pinned to an older izzy-ds this sets `devDependencies["izzy-ds"]` to the exact running version (spec §9.5: kit files and dependencies follow the installed version). A `Conflict` goes into `plan.conflicts`.
  - When `<packageDir>/package.json` changes, add `installStep(pm, config.packageDir)` for the package manager `detectPackageManager(root, config.packageDir)` finds. `update`'s dependency edits are the `package.json` integrates, and the lockfile changes only through that package-manager install, never by hand.
  - The package manager's install comes before the impeccable `run`, as in the wire plan (issue #139).
  - An unchanged repo gets a plan with no steps and the note `up to date`.
  - **Protected kit blocks** (Task 2, round 7: derive, don't trust). The draft carries `kitBlocks` for every `PROTECTED_KIT_BLOCKS` pair it rewrites: the installed version's text for that block. The kit can only regenerate its current text (`agentsBlock(pkgRoot)`, `@AGENTS.md`, `codeownersSteps`' block), so that is what it passes, and a kit upgrade always confirms a changed block, which is accepted.
    - A block whose content equals it is replaced without asking.
    - Any other content is kept as a step marked `confirm: 'needs-confirmation'`: team text, planted markers, or text that only matches a manifest digest.
    - `izzy-ds update` prints the diff of those steps, re-rendered with `renderPlanDiff` from the finalised plan restricted to them.
    - Applying the plan goes through `planConfirmation` and Task 16's `ConfirmDeps`. On a terminal, `confirm('Type update to apply this plan: ')` must return `update`; any other answer returns 1 and writes nothing. `--yes` skips the prompt.
    - With no terminal and no `--yes` it exits 2: `izzy-ds update would replace edited text in <path>; review the diff and re-run with --yes`.

- [ ] **Step 1: Write the failing tests**

Set up a repo with Task 12's plans made with `deps.pkgRoot` and applied with `{ runner: <fake>, pkgRoot }`, where `pkgRoot` is a temp package root (Global Constraints). Then change a template in that package root and pass it to `planUpdate` as `deps.pkgRoot`. Adapters are `lifecycleStub`s. Then:
- An unmodified kit file is replaced.
- A locally edited kit file becomes the conflict `modified locally`, and its bytes are unchanged.
- A removed template gets a `delete`.
- An adapter integrate on `project.pbxproj` is dropped with the note.
- A compat bump of a tool listed in `package.json` plans the `package.json` integrate and `PM_COMMANDS[pm].install`, checked once for an npm repo and once for a pnpm repo.
- A repo whose `package.json` pins `izzy-ds` `9.9.8` (and `manifest.kit` `9.9.8`), updated from a package root at `9.9.9` (test inputs), gets the `package.json` integrate setting `devDependencies["izzy-ds"]` to `9.9.9`, followed by `PM_COMMANDS[pm].install`, for npm and for pnpm.
- With `.claude/skills/impeccable/SKILL.md` at a version other than the one the manifest recorded for claude-code (test inputs; the real bundle is never the pin), the plan has the exact impeccable `run` and its hook listings.
- With `.claude/skills/impeccable/SKILL.md` at the bundle version the manifest recorded (test inputs, since the fake runner installs nothing), applying `update` and then running it again gives no steps and the note `up to date` the second time.
- An older running version throws.
- Planted izzy-ds markers with a planted manifest digest around team text in root `AGENTS.md`: the plan's step is marked `needs-confirmation`, `updateCommand`/`applyCommand` with `fakeIO` and a stub `ConfirmDeps` (no TTY) return 2 with the message and leave the file unchanged, `--yes` applies it, and a TTY answer `update` applies it. An untouched kit block (its content equals `kitBlocks`) is replaced with no prompt.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/update.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Every plan the command writes goes through Task 2's `recordPlan(root, plan)` first and only then `writePlan`, as in Task 12 (Task 3, round 8b).

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/update.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/update.ts src/cli test/lifecycle/update.test.ts package.json package-lock.json
git commit -m "feat(lifecycle): izzy-ds update for kit files and pinned dependencies"
```

### Task 15: `izzy-ds migrate`

**Files:**
- Create: `src/lifecycle/migrate.ts`, `src/cli/commands/migrate.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/migrate.test.ts`

**Interfaces:**
- Consumes: Tasks 2–3 (`finalizePlan`, `assertAllowed`); `SPEC_FORMATS` (Plan 2 `src/spec/parse.ts`).
- Produces:

```ts
export interface Migration { file: 'config' | 'spec'; from: number; to: number; apply(text: string): string }
export const MIGRATIONS: Migration[] = [];                     // no format change exists yet at @1
export const CURRENT_FORMATS: { readonly config: 1; readonly spec: number };
  // spec is derived from Plan 2's SPEC_FORMATS (the number after '@' in SPEC_FORMATS.component, which equals SPEC_FORMATS.pattern's), never a second literal
export async function planMigrate(root: string, opts: { date: string; migrations?: Migration[]; current?: { config: number; spec: number } }, deps?: { pkgRoot?: string }): Promise<Plan>;
```

- Versions come from the config `version` and from the spec frontmatter `spec: izzy-ds/(component|pattern)@<n>`. That is the format Plan 2's parser refuses with `run izzy-ds migrate`.
- Only the repo's own specs under `specs/` are migrated. A consumer's `.izzy-ds/home/specs/` is the home's generated mirror: it is skipped, and the home migrates its own specs.
- Migrations chain from a file's version to the current one, as one `integrate` per file. Any change adds `['izzy-ds','build']` for home and both.
- A file newer than current throws `made by a newer izzy-ds (<file>@<n>)`.

- [ ] **Step 1: Write the failing tests**

- With a test-only migration `{ file: 'config', from: 1, to: 2 }` and `current.config: 2`, the plan is exactly one config integrate plus `build`.
- With no migrations, the plan is empty.
- A spec at `@3` throws.
- The integrate passes `assertAllowed('migrate', …)`.
- `CURRENT_FORMATS.spec` equals the number in `SPEC_FORMATS.component`.
- In a consumer, a spec at `@0` (a test input) under `.izzy-ds/home/specs/` is not planned, and the plan is empty.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/migrate.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Every plan the command writes goes through Task 2's `recordPlan(root, plan)` first and only then `writePlan`, as in Task 12 (Task 3, round 8b).

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/migrate.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/migrate.ts src/cli test/lifecycle/migrate.test.ts
git commit -m "feat(lifecycle): izzy-ds migrate for schema-bearing files"
```

### Task 16: `izzy-ds remove`

**Files:**
- Create: `src/lifecycle/remove.ts`, `src/cli/commands/remove.ts`
- Modify: `src/cli/program.ts`, `src/lifecycle/plan/apply.ts` (finishing a `remove`), `src/cli/commands/apply.ts` (the confirmation)
- Test: `test/lifecycle/remove.test.ts`

**Interfaces:**
- Consumes: Task 1 (`upsertBlock`, `Reversal`, `renderPlanDiff`); Task 2 (`loadJournal`, `loadManifest`, `blockKey`, `isKitHookHandler`, `PROTECTED_KIT_BLOCKS`, `IZZY_HOOK_MARKER`, `HOOK_HOSTS`, `applyReversal`, `isStrictSubtraction`, `JOURNAL_ADDS_CONTENT`, `JOURNAL_PATH`, `MANIFEST_PATH`, `finalizePlan`); Task 3 (`applyPlan`, which this task modifies); Task 4 (`detectPackageManager`, `installStep`); Task 7 (`CODEOWNERS_MARKER`, `codeownersPath`); Task 12 (its plans, in the tests); `removeFileSafe` (Plan 0).
- Produces:

```ts
export async function planRemove(root: string, opts: { date: string }, deps?: { pkgRoot?: string }): Promise<Plan>;
  // its draft carries kitBlocks (Task 2): agentsBlock(pkgRoot) for 'AGENTS.md#izzy-ds', '@AGENTS.md' for 'CLAUDE.md#izzy-ds-agents',
  // codeownersSteps' block for the current config for '<codeownersPath>#izzy-ds', gitignoreBlock() for '.gitignore#izzy-ds-state'
  // and productFactsBlock(config) for 'PRODUCT.md#izzy-ds-product' (round 9, M-2: remove checks every regenerated kit block)
export interface ConfirmDeps {   // modelled on Task 17's TrustDeps
  isTTY: boolean;                                // default: process.stdin.isTTY && process.stdout.isTTY ("on a terminal")
  confirm(text: string): Promise<string>;        // prints text and returns the typed answer; default: a readline question
}
// applyCommand(opts, io, deps?: { confirm?: ConfirmDeps; … }) and removeCommand(opts, io, deps?) take it through their deps
// (the Global Constraints' `<name>Command(opts, io, deps?)`; ConfirmDeps is exported from src/cli/commands/apply.ts, Task 3)
```

- **Steps, in order** (spec §9.5):
  1. Journal edits, newest entry first, with each entry's edits in reverse order. Edits to `.izzy-ds/config.json` are skipped, because the config is project-owned and stays, with the note `config.json kept`:
     - An edit to a `HOOK_HOSTS` file is reverted only by the json-hook-strip, never by another reversal (Task 2's rule `remove-hook-host`): plan `applyReversal(strip, current)`, a surgical edit that keeps the team's formatting. `strip` is `{ kind: 'json-hook-strip', marker: IZZY_HOOK_MARKER, created }`, where `created` is the union of the `created` of every journal edit's json-hook-strip on that file (a file's json-unset edits on the same pointer union their `created` the same way, so an `update` reverse with `created: []` doesn't leave an emptied `devDependencies` container behind); when any of them has none (an older journal), it is left out, and every emptied container goes. The strip is planned once per file, at its newest edit, and the file's older edits are skipped. (The edit's exact inverse passes too when its tree is the strip result, but the strip is what Task 16 plans.) When a journal entry lists the file in `created` and that result is `{}`, plan a `delete` of the file at its current digest instead; `finalizePlan` keeps it (`isIzzyOnlyHookHost`). A JSON host a journal entry lists in `created` whose content after the strip is `{}` apart from whitespace counts as empty and is deleted (Task 12 fix round 1: `init` creates `.claude/settings.json` and `.codex/hooks.json` from `''`, and their strip leaves `{}\n`). When the strip returns null, it's the conflict at the end of this list. The rules below are for every other file.
     - When the current content equals the edit's `after` and `isStrictSubtraction(edit.before, edit.after, edit.path)` (Task 2) holds, plan its exact inverse. A reversal never adds content: when the exact inverse would add any (a planted or hand-edited journal), it is the conflict `journal edit would add content; remove it by hand` (Task 2's `JOURNAL_ADDS_CONTENT`), and `assertAllowed` refuses that step with rule `remove-adds-content`.
     - Otherwise, when its `reverse` still applies (a json-unset whose value still matches, or a json-hook-strip, which removes every handler Task 2's `isKitHookHandler` matches), plan that result. It is computed with Task 2's `applyReversal`, which is also what `assertAllowed`'s `remove` rule checks against. A local copy would drift.
     - An integrate edit that a newer journal entry already reversed or superseded is skipped, not a conflict. For example, an `update` re-pinned `izzy-ds` and its own reversal has just removed the key, so the older `init` edit's `json-unset` no longer applies.
     - Otherwise it's a conflict: `changed since izzy-ds edited it; not reverted`.
  2. A `delete` for every `manifest.files` entry, at its recorded digest.
  3. An empty `managed-block` for every `manifest.blocks` key, and for the CODEOWNERS block.
  4. A `delete` of each host file that step 3 empties, when a journal entry lists it in `created` (the kit created it, Task 3) and its content after step 3 is empty apart from whitespace. The `delete` carries the digest of that content. A host no journal entry lists in `created` (an `AGENTS.md` the team had before, or a CODEOWNERS file that `izzy-ds build` wrote outside any plan) keeps its other content, even when that is nothing.
  5. `installStep(pm, config.packageDir)`, when `<packageDir>/package.json` is reverted.
- Notes:
  - `detached (kept as project files): <generated paths>`
  - `DESIGN.md and .impeccable/design.json stay as they are`
  - `impeccable stays installed; it was installed with <command>`
- **Confirmation** (Task 2's accepted residual). For files outside every protected set, a planted journal can still make `remove` delete content the kit never added; a planted manifest can't, since its keys count only inside `KIT_CREATE_GLOBS`. The plan diff is the only place such a deletion shows. So:
  - `izzy-ds remove` prints the plan diff in full after writing the plan, every removed line included. The diff shown is re-rendered with `renderPlanDiff(root, plan)` from the finalised plan, never read from `plan.diff` on disk.
  - The planning run calls Task 2's `recordPlan(root, plan)` before `writePlan` (Task 3, round 8b); `apply` refuses a plan.json this user didn't make, or one swapped after the prompt (Task 3 step 1, round 8).
  - Applying a `remove` plan needs explicit confirmation, decided by Task 2's `applyConfirmation` (planConfirmation with the mark re-derived from the disk) and asked through `ConfirmDeps`. On a terminal (`isTTY`: stdin and stdout both TTYs), `izzy-ds apply` prints the re-rendered diff and calls `confirm('Type remove to apply this plan: ')`; the answer `remove` applies, any other answer returns 1 and writes nothing.
  - `--yes` skips the prompt, on a terminal too.
  - Without a terminal and without `--yes`, it refuses with exit 2: `a remove plan needs confirmation: run izzy-ds apply in a terminal, or pass --yes after reading the plan diff`.
  - Other commands' plans are unchanged, except an `update` plan with steps marked `needs-confirmation` (Task 14), which uses the same seam.
- After a successful `remove`, `applyPlan` deletes `JOURNAL_PATH` and `MANIFEST_PATH` with `removeFileSafe`, instead of appending an entry. It clears `pending`, deletes staging, `plan.json` and `plan.diff` first, and the journal and manifest last, so a crash in between leaves a journal that a re-run can still read.

- [ ] **Step 1: Write the failing tests**

- Apply Task 12's plans to a fixture where `AGENTS.md` exists with team text and `CLAUDE.md` and `.gitignore` don't (stated in the test), then plan and apply `remove`:
  - `readTree` equals the original tree plus the project-owned files setup created (config, tokens, `PRODUCT.md` outside its block) and the detached generated outputs.
  - These are gone: `.izzy-ds/journal.json`, `.izzy-ds/manifest.json`, the skill dirs, `izzy-ds` in `package.json`, the izzy-ds hook entries, and the `CLAUDE.md` and `.gitignore` the kit created.
  - `AGENTS.md` is byte-identical to the original team text.
  - The last step is `PM_COMMANDS[pm].install`, after the `package.json` revert.
- A kit-created `.gitignore` to which the team added a line after setup keeps that line, and is not deleted.
- An unrelated `devDependency` added later still lets `izzy-ds` be removed, through the json-unset reversal.
- A team-formatted `.claude/settings.json` with one-line arrays and an empty `"PostToolUse": [ ]` comes back byte-identical after `init` then `remove`.
- A hand-edited gallery entry line in a project file becomes a conflict, and the file is unchanged.
- `removeCommand` prints the diff `renderPlanDiff` gives for the finalised plan (a `plan.diff` edited on disk changes nothing it shows). `applyCommand` for a `remove` plan with `fakeIO` and a stub `ConfirmDeps`: without a TTY and without `--yes` it returns 2 and changes nothing; with `--yes` it applies without calling `confirm`, with and without a TTY; on a TTY, the answer `remove` applies and any other answer returns 1 and changes nothing.
- The planned `kitBlocks` hold `agentsBlock(pkgRoot)`, `@AGENTS.md` and the CODEOWNERS block for the fixture's config, and a CODEOWNERS block a team edited inside the kit's markers is the conflict `edited by hand`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/remove.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle src/cli test/lifecycle/remove.test.ts
git commit -m "feat(lifecycle): izzy-ds remove reverses journaled edits and detaches outputs"
```

### Task 17: The trust store, native executables and `izzy-ds trust`

When this task lands, `planSetup`'s next steps get back the line `Ask the developer to run <cliCommand(root, packageDir)> trust in a terminal.`, left out while `trust` isn't built (guide finding 3).

**Files:**
- Create: `src/lifecycle/trust/store.ts`, `src/lifecycle/trust/kit-integrity.ts`, `src/cli/commands/trust.ts`
- Modify: `src/cli/program.ts`, `src/check/core-checks.ts` (one import line and one `kitIntegrityCheck` entry in the array literal), `test/repo/hygiene.test.ts` (one `WRITE_ALLOWLIST` line for `src/lifecycle/trust/store.ts`, Global Constraints)
- Test: `test/lifecycle/trust.test.ts`

**Interfaces:**
- Consumes: Task 1 (`blockDigest`, `findBlock`); Task 2 (`kitVersion`, `loadManifest`, `blockKey`, `MANIFEST_PATH`, `userStateDir`); from Plan 0: `NativeManifest`, `CoreCheck`, `Config`, `loadConfig`; `loadNativeManifest`, `NativeIntegrityError` (`src/core/native.ts`); `trustExecutables`, `TrustedExecutable`, `TrustExecutableResolver` (`src/core/trust-executables.ts`); `packageRoot` (`src/core/package-root.ts`). Plans 5 and 6 append their resolvers to Plan 0's `trustExecutables` (Plan 5: the SwiftLint binary; Plan 6: every cached detekt and compose-rules JAR of both engines), and call Plan 0's `verifiedNativePath`; this task defines neither.
- Produces:

```ts
// trust/store.ts
export interface TrustSnapshot {
  repo: string; kitVersion: string;
  packageDigest: string;                        // sha256 over sorted (relpath, sha256) pairs of the installed package's own files (below)
  configDigests: Record<string, string | null>; // .izzy-ds/config.json, .izzy-ds/manifest.json, every manifest file, every block (blockKey)
  native: Record<string, string>;               // NativeManifest entries, each verified against the file on disk
  executables: Record<string, string | null>;   // absolute path → sha256 (null = absent), for every path Plan 0's trustExecutables resolvers return
}
export interface TrustRecord extends TrustSnapshot { trustedAt: string }
export interface TrustStatus { trusted: boolean; reasons: string[] }   // one reason per changed item
export function trustFilePath(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string;   // defaults: process.env, process.platform
export async function computeTrustSnapshot(root: string, pkgRoot?: string): Promise<TrustSnapshot>;   // pkgRoot default: <root>/<config.packageDir>/node_modules/izzy-ds
export async function verifyTrust(root: string, env?: NodeJS.ProcessEnv): Promise<TrustStatus>;
export async function recordTrust(snapshot: TrustSnapshot, date: string, env?: NodeJS.ProcessEnv): Promise<void>;
export async function revokeTrust(root: string, env?: NodeJS.ProcessEnv): Promise<void>;
export async function pinnedInstallProblem(root: string, pkgRoot?: string): Promise<string | null>;   // pkgRoot: the running package, default packageRoot()
// trust/kit-integrity.ts
export function createKitIntegrityCheck(pkgRoot?: string): CoreCheck;   // stage 'freshness'; pkgRoot default: packageRoot()
export const kitIntegrityCheck: CoreCheck;                              // createKitIntegrityCheck(); the registered one
// cli/commands/trust.ts
export interface TrustDeps { isTTY: boolean; prompt(question: string): Promise<string> }   // default: process.stdin.isTTY and a readline question
export async function trustCommand(opts: { status?: boolean; revoke?: boolean }, io: CommandIO, deps?: TrustDeps): Promise<0 | 1 | 2>;
```

- **`trustFilePath`** sits outside every repo (spec §9.6). `$XDG_CONFIG_HOME/izzy-ds/trust.json` wins on every OS when `XDG_CONFIG_HOME` is set. Otherwise it is `%APPDATA%\izzy-ds\trust.json` on Windows, else `~/.config/izzy-ds/trust.json`. So a test that sets `XDG_CONFIG_HOME` never touches the real profile, on the Windows CI leg too. The file is `<userStateDir(env, platform)>/trust.json`, built with Task 2's `src/lifecycle/user-dir.ts`. That keeps it in the same directory as Task 3's per-user pending record.
  - The folder comes from Task 2's `ensureUserStateDir()` (created 0700, tightened to 0700, refused with `PlanError('user-dir')` when another user owns it), and the file is written with `writeFileSafe(dir, 'trust.json', …)`, then `chmod 0600` (the `WRITE_ALLOWLIST` line for `store.ts`). On Windows the modes are a no-op, and the per-user `%APPDATA%` ACL applies.
  - The file maps each repo's realpath to its `TrustRecord`.
- **The package digest works with any package manager.** It covers the installed package's own files: `package.json`, `dist/**`, `native-dist/**`, `skills/**`, `templates/**` and `compat.json`. They are read under `realpath(<root>/<config.packageDir>/node_modules/izzy-ds)`, the path every supported install layout provides: npm, pnpm's symlink, Yarn classic, and Yarn Berry's `node-modules` and `pnpm` linkers (Task 4). No lockfile entry is read.
- **Cached executables:** each path returned by Plan 0's `trustExecutables` resolvers is digested. When the resolver gives `expected`, a different digest is never recorded: `trust` refuses, and `verifyTrust` reports `<path> doesn't match its pinned digest`. Plan 6's `expected` values come from `native-dist/android/external-tools.json`, which the package's native manifest covers. An absent file is recorded as `null`, and fetching it later changes the snapshot, so the developer re-trusts after `izzy-ds tools fetch`.
- **`pinnedInstallProblem`** returns a reason, or `null` when both of these hold:
  - `realpath(packageRoot())` (Plan 0) equals `realpath(<root>/<config.packageDir>/node_modules/izzy-ds)`
  - `<config.packageDir>/package.json` `devDependencies["izzy-ds"]` is an exact version (`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`) and equals the installed `package.json` version
- **Native digests:** the approved digests come only from the installed package's `native-dist/manifest.json`, read with Plan 0's `loadNativeManifest`, which npm provenance ties to the release workflow (Task 20). They never come from a file in the repo.
- **`createKitIntegrityCheck(pkgRoot)`** (spec §9.6: CI verifies the repo's kit-managed copies against the published digests) reads `manifest.files`. The registered `kitIntegrityCheck` uses `packageRoot()`; tests build one over a temp package root. Each entry's `source` is the Plan 0 `create.source` that the adapter or this plan set on the kit file (for example Plan 5's IzzyDSTestKit files and Plan 6's Android kit), recorded at apply (Task 3). So `source` names the package file the copy came from.
  - When `source` is a key of the installed package's `NativeManifest` (`loadNativeManifest(pkgRoot)`), the repo copy's sha256 must equal that digest. A mismatch is an `error` unit naming the path and its `source`. A `NativeIntegrityError` from `loadNativeManifest` is an `error` unit with its message.
  - Entries whose `source` is `null` or not in the native manifest aren't checked here; `doctor` reports them as locally modified kit files (Task 22).
  - It returns one unit, `core:freshness:kit-integrity`.
- **CLI:**
  - `trust` prints the snapshot and what differs from the stored record. It then requires `deps.isTTY` and `deps.prompt('Type trust to trust this repo: ')` returning `trust`. Without a TTY it returns 2: `izzy-ds trust must be run by the developer in a terminal`. Any other answer returns 1 and writes nothing.
  - `--status` needs no TTY. It prints `verifyTrust` and returns 0 when trusted, 1 when not.
  - `--revoke` removes the record and returns 0.

- [ ] **Step 1: Write the failing tests**

Point `XDG_CONFIG_HOME` at a temp dir. The fixture package root is a temp copy with a fake `native-dist/` holding labelled test-input bytes.
- After `recordTrust(computeTrustSnapshot(…))`, `verifyTrust` is `{ trusted: true, reasons: [] }`.
- `trusted: false`, with a reason naming the item, after any of these changes (Review Focus 5):
  - one byte of a native file
  - one byte of the installed `dist/cli/index.js`, the same for an npm layout, a pnpm symlinked one (it creates a real symlink, so `it.skipIf(process.platform === 'win32')`), and a config with `packageDir: 'web'` whose package sits at `web/node_modules/izzy-ds`
  - the installed version
  - `.izzy-ds/config.json`
  - a managed block's content
- A test resolver is pushed into Plan 0's `trustExecutables` (removed in `afterEach`) and returns a temp test-input file:
  - changing one byte of the file gives `trusted: false`, with the path in the reason
  - with `expected` set to a different digest, `trust` refuses before writing anything
  - a file absent at trust time and fetched later gives `trusted: false`
- Editing `AGENTS.md` outside the block keeps the repo trusted.
- An untrusted repo gives `not trusted on this machine`.
- `pinnedInstallProblem` reports `izzy-ds must be pinned to an exact version` for `^0.1.0`, and `not the project's installed izzy-ds` for another package root. With `packageDir: 'web'` it reads `web/package.json` and `web/node_modules/izzy-ds`, and returns `null` when both match.
- `trustCommand` with `deps.isTTY: false` returns 2 and leaves the trust file unchanged.
- `trustCommand` with `deps.isTTY: true` and a prompt answering `trust` returns 0, and `verifyTrust` is then trusted. Answering `no` returns 1 and leaves the trust file unchanged.
- `--status` returns 0 on a trusted repo and 1 on an untrusted one, with no TTY. `--revoke` returns 0, and `--status` then returns 1.
- `trustFilePath` with `XDG_CONFIG_HOME` set is under it for platform `win32` and `linux` alike. With it unset, `trustFilePath({ APPDATA: <dir> }, 'win32')` is under `<dir>`, and `trustFilePath({ HOME: <dir> }, 'linux')` is `<dir>/.config/izzy-ds/trust.json`.
- The trust file's mode is `0600` (`it.skipIf(process.platform === 'win32')`).
- `createKitIntegrityCheck(<fixture package root>)`, with a manifest entry whose `source` is `native-dist/ios/IzzyDSTestKit/Package.swift` (a test input listed in the fixture package's native manifest): `error` naming the path when the repo copy differs from that digest, and `pass` when it matches. An entry with `source: null` and one whose `source` isn't in the native manifest are not checked.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/trust.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/trust.test.ts test/repo/hygiene.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/trust src/check/core-checks.ts src/cli test/lifecycle/trust.test.ts test/repo/hygiene.test.ts
git commit -m "feat(lifecycle): per-machine trust store covering config, package and native executables"
```

### Task 18: The `izzy-ds` skill and its playbooks (after Tasks 13–17, 22 and 23, after Plans 1–2 merge, and after the unslop plan's Task 5)

When `new-component.md` lands, `planSetup`'s Button line points at it again (`… (new-component playbook)`), as it points at the spec template until then (guide finding 3).

**Files:**
- Create: `skills/izzy-ds/playbooks/init.md`, `adopt.md`, `new-component.md`, `token-change.md`, `migration-wave.md`, `skills/izzy-ds/reference/proposal.md`
- Modify: `skills/izzy-ds/SKILL.md` (replaces Task 5's placeholder)
- Exists already: `skills/izzy-ds/unslop.md`, from Task 5 of the unslop plan (`docs/plans/2026-11-01-unslop.md`). This task links it and doesn't change it.
- Modify: `plugins/izzy-ds/skills/izzy-ds/**`, the plugin's copy, rewritten by `npm run sync:plugin-skill` (Task 19). Task 19's hygiene test fails until the copy matches.
- Test: `test/repo/skill.test.ts`

**Interfaces:**
- Consumes: every command and option `buildProgram()` registers (Plans 1–3), which needs Tasks 13–17, 22 and 23 merged; `PROPOSAL_KEYS`, `CLUSTER_KEYS` and `MEMBER_KEYS` (Task 11).
- Produces: the skill folder. `skillSteps` copies it (Task 5), the npm package ships it (Plan 0 `files`), and `npx skills add` and the plugin find it (Task 19).

- **Frontmatter**, checked against agentskills.io: `name` is 1–64 characters of `[a-z0-9-]` with no `--` and matches the folder, and `description` is 1–1024 characters.

```yaml
---
name: izzy-ds
description: Set up and run izzy-ds, the kit that makes a team's own design system enforceable for AI agents on web, SwiftUI and Jetpack Compose. Use when installing izzy-ds in a new or existing project, adding or changing a component or token, syncing a design-system home repository, migrating raw values to tokens, or when an izzy-ds command, plan or hook message appears.
license: MIT AND CC-BY-4.0
---
```

- **`SKILL.md` body**, under 500 lines, in this order:
  1. The CLI does the mechanical steps; you make the decisions with the developer.
  2. Hard rules:
     - Show `.izzy-ds/plan.diff`, including its hooks section, and get approval before `npx izzy-ds apply`.
     - Never run `izzy-ds trust`.
     - Never edit generated files, or `.izzy-ds/{baseline,journal,manifest}.json`.
     - Use exact versions. Run izzy-ds the way the CLI's last printed line names it: `<packageDir>/node_modules/.bin/izzy-ds <cmd>` once installed, `npx --prefix=/ izzy-ds@<version> --root <root> <cmd>` before. The playbooks write `npx izzy-ds <cmd>` for short, which runs the installed copy only when `packageDir` is `.`.
     - Never invent content.
  3. Which playbook to use. `new-component.md` holds the definition of done, and its review step links `unslop.md`.
  4. A command table: `init`, `adopt`, `apply`, `sync`, `update`, `migrate`, `doctor`, `remove`, `trust`, `build`, `check` and `attest`.
  5. A closing credits line: `unslop.md` adapts [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)) and is licensed CC BY 4.0; the rest of the skill is MIT. The line is here because `CREDITS.md` isn't copied into projects.
- **Playbooks.** Each step names its exact command.
  - `init.md` (spec §9.1):
    1. `npx --prefix=/ izzy-ds@<version> init`, show the diff, get approval, then the `apply --plan <digest>` command init printed.
    2. `/impeccable init`.
    3. Set up the brand through impeccable new-work or an existing brand file, into `.izzy-ds/adoption/proposal.json` per `reference/proposal.md`. Map every appearance the product has. One is enough, and every mapped appearance must name the same tokens.
    4. `npx izzy-ds init --page`, which writes a read-only page: the developer reads it, and the approval is recorded in `proposal.json` (`approved: true`, or `skip: true`, per cluster, only on the developer's word); `init --page` again after each change.
    5. `npx izzy-ds init --scaffold …`, then apply.
    6. Draft the foundations specs with the developer.
    7. Take Button through new-component on every platform.
    8. Trust, Codex `/hooks`, and branch protection.

    In a consumer repository, skip steps 2–4 and 6: PRODUCT.md, DESIGN.md, tokens and foundations come from the home. Run `npx izzy-ds init --scaffold --role consumer --home <url>#<ref> …` instead.
  - `adopt.md` (spec §9.2):
    1. Scan, then `--wire`, then apply.
    2. `--propose`. Name the clusters with the developer on the page, map each appearance, and set `approved`.
    3. `--import`, then apply.
    4. `npx izzy-ds adopt --baseline --reason "<who>: <why>"`, then apply.
    5. Draft specs from existing components only.
    6. Migrate in waves.
  - `new-component.md` (spec §6, §7.6):
    1. Copy the spec from `.izzy-ds/templates/specs/component.md`.
    2. Implement it per platform.
    3. `npx izzy-ds check`.
    4. impeccable `harden`, then `audit` or `audit.native`, then the unslop review (a link to `../unslop.md`), then `polish`, then a final audit.
    5. `npx izzy-ds attest <Spec> --impeccable <x.y.z> --commands harden audit unslop polish audit --p0 <n> --p1 <n>`, with `audit.native` for iOS and Android (Plan 2 Task 13). Draft specs need no attestation.
  - `token-change.md` (spec §9.4):
    - In the home: edit `tokens/` with the reason, then `npx izzy-ds build`, `npx izzy-ds check`, a PR, and the tag `izzy-ds-home@<semver>`.
    - In a consumer: `npx izzy-ds sync --ref izzy-ds-home@<semver>`, apply, `npx izzy-ds check`, and a PR.
  - `migration-wave.md` (spec §9.2 step 5): one file set per PR, then `npx izzy-ds check --update-baseline`. When ready, `npx izzy-ds adopt --level <platform>=strict`.
- **`reference/proposal.md`** documents `Proposal`, `ProposalCluster` and `ProposalMember` field by field, matching Task 11's types.

- [ ] **Step 1: Write the failing test**

`skill.test.ts`:
- The frontmatter parses and meets the limits above, and `SKILL.md` has fewer than 500 lines.
- The frontmatter's `license` is exactly `MIT AND CC-BY-4.0`, and the last non-empty line of `SKILL.md` contains `https://github.com/heydamir/unslop` and `CC BY 4.0`.
- Every `npx izzy-ds <cmd>` in the skill folder names a command that `buildProgram()` registers, and every `--flag` after it on the same line is one of that command's options.
- No file contains `@latest`.
- `reference/proposal.md` names, in backticks, every key in Task 11's `PROPOSAL_KEYS`, `CLUSTER_KEYS` and `MEMBER_KEYS`.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo/skill.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write the skill files**

- [ ] **Step 4: Run it to verify it passes**

Run: `npx vitest run test/repo/skill.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
npm run sync:plugin-skill
git add skills plugins/izzy-ds/skills test/repo/skill.test.ts
git commit -m "feat(skill): izzy-ds skill with init, adopt, component, token and wave playbooks"
```

### Task 19: The Claude Code plugin marketplace and skill discovery

**Files:**
- Create: `.claude-plugin/marketplace.json`, at the repo root, which is the marketplace root.
- Create: the plugin folder `plugins/izzy-ds/`, holding only what spec §12 says the plugin bundles:
  - `plugins/izzy-ds/.claude-plugin/plugin.json`;
  - `plugins/izzy-ds/hooks/hooks.json`, the per-edit hook;
  - `plugins/izzy-ds/skills/izzy-ds/**`, a copy of the skill that `scripts/sync-plugin-skill.mjs` writes. Nobody edits it by hand.
- Create: `scripts/sync-plugin-skill.mjs`
- Modify: `package.json` (script `"sync:plugin-skill": "node scripts/sync-plugin-skill.mjs"`)
- Modify: `.github/workflows/ci.yml` (add a `plugin` job)
- Test: `test/repo/plugin.test.ts`

**Interfaces:**
- Consumes: `pluginHooksJson()` (Task 5).

**Why a plugin folder.** Claude Code copies a plugin's folder into its cache. With `"source": "./"`, that folder was the whole repo, so the plugin would carry the example's © IZZY brand assets and its OFL fonts, which its `MIT AND CC-BY-4.0` licence doesn't cover. `plugins/izzy-ds/` holds only the skill and the hook, so that licence is accurate.
- **The canonical skill stays at `skills/izzy-ds/`.** npm (`files`) and `npx skills add` read it. npm's `files: ["skills"]` matches the root folder only, so `plugins/izzy-ds/skills/` stays out of the npm package (checked with `npm pack --dry-run`, npm 10.9.9, 2026-11-01).
- **A copy, not a symlink.** The Claude Code docs (`plugins/host-marketplace`, checked 2026-11-01): "For plugins installed from a local path, or from a `command` source whose `mode` is the default `copy`, Claude Code preserves only symlinks that resolve within the plugin's own directory and skips all others." A link from the plugin folder to `skills/izzy-ds/` would be dropped there.

- **`marketplace.json`.** The marketplace reference (verified) says `name`, `owner` and `plugins` are required, and `allowCrossMarketplaceDependenciesOn` goes in the root marketplace. The entry's `source` is a relative path to the plugin folder, in the documented form. Claude Code's marketplace reference (`plugins/marketplace-reference`, checked 2026-11-01) says of a relative-path source: "Resolves from the marketplace root, so `./plugins/formatter` maps to `<root>/plugins/formatter`. Paths containing `..` fail validation, and on macOS/Linux a backslash after the leading `./` is refused, so use forward slashes." The marketplace root "is the directory that contains `.claude-plugin/`" (`plugins/create-marketplace`).

```json
{
  "name": "izzy-ds",
  "description": "izzy-ds: make your own design system enforceable for AI coding agents",
  "owner": { "name": "IZZY Agency" },
  "allowCrossMarketplaceDependenciesOn": ["impeccable"],
  "plugins": [{ "name": "izzy-ds", "source": "./plugins/izzy-ds", "description": "The izzy-ds skill and the Swift/Kotlin edit-tier hook" }]
}
```

- **`plugins/izzy-ds/.claude-plugin/plugin.json`:**
  - `name` `izzy-ds`
  - `version` equal to `package.json`
  - a `description`, `author` `{ "name": "IZZY Agency" }`, `license` `MIT AND CC-BY-4.0` and `repository` `https://github.com/IZZY-Agency/izzy-ds`. The SPDX expression covers the folder's contents: the skill is MIT, except `skills/izzy-ds/unslop.md`, which is CC BY 4.0.
  - `"dependencies": [{ "name": "impeccable", "marketplace": "impeccable" }]`. impeccable's marketplace and plugin are both named `impeccable`, with source `./plugin`, per `pbakaus/impeccable` `.claude-plugin/marketplace.json`.
  - **No `version` on the dependency.** Constraints resolve against `<plugin>--v<version>` tags, and impeccable tags `skill-v*`. For a relative-path source, a version mismatch disables the dependent plugin, and impeccable's main branch already lists 4.7.1. The plugin therefore can't pin impeccable, so `doctor` reports a mismatch instead (spec §12).
  - **The version lives only in `plugin.json`.** An entry `version` as well raises a validate warning, which fails `--strict`.
- **`plugins/izzy-ds/hooks/hooks.json`** is exactly `pluginHooksJson()`. Its command runs the project's installed izzy-ds through `${CLAUDE_PROJECT_DIR}`, so the hook needs no other file in the plugin. The hook skips itself under `--source plugin` when the project hook exists (Task 21).
- **`scripts/sync-plugin-skill.mjs`**, run from the repo root as `npm run sync:plugin-skill`, takes no arguments:
  - It makes `plugins/izzy-ds/skills/izzy-ds/` byte-identical to `skills/izzy-ds/`. It copies every file, overwrites changed ones and removes files the source no longer has.
  - It never writes a symlink. A symlink anywhere under `skills/izzy-ds/` makes it exit 1, naming the path, and write nothing.
  - Every change to `skills/izzy-ds/` runs it and commits the copy in the same commit: Task 18 here, and the unslop plan's Task 5 when this task is already on main.
- **The `plugin` job in `ci.yml`:** `ubuntu-24.04`, `timeout-minutes: 10`, checkout with `persist-credentials: false`, setup-node, then two runs: `npx --yes -p @anthropic-ai/claude-code@2.1.310 claude plugin validate . --strict` and the same with `plugins/izzy-ds` in place of `.`.
  - The validate command exits 0, 1 or 2.
  - From the marketplace root, `validate .` checks `marketplace.json`, and "also validates each entry whose `source` is a local path" (`plugins/troubleshooting`), which covers `plugin.json`. But "from a marketplace directory, Claude Code doesn't open the skill, agent, command, or hook files of plugins the marketplace lists in other directories … To find errors in those files, validate each plugin directory" (`plugins/cli-reference`, checked 2026-11-01). So the second run validates `plugins/izzy-ds`.
- **Skill discovery,** verified in vercel-labs/skills `docs/creating-skills.md`: `skills/` is searched three levels deep, and plugin manifests also declare skills. `npx skills add IZZY-Agency/izzy-ds --skill izzy-ds` therefore finds `skills/izzy-ds`. This route tracks the repo, not a release (spec §12).
  - The skills CLI also walks the folders that plugin manifests declare, so it reaches the plugin's copy too. Its `discoverSkills` drops a duplicate name ("Duplicate names are dropped unless `includeDuplicateNames`", vercel-labs/skills, checked 2026-11-01). The copy is byte-identical, so `npx skills add` still offers one `izzy-ds` skill.

- [ ] **Step 1: Write the failing test**

`plugin.test.ts`:
- Both manifests parse: `.claude-plugin/marketplace.json` and `plugins/izzy-ds/.claude-plugin/plugin.json`.
- The marketplace entry's `source` is exactly `./plugins/izzy-ds`, and the entry has no `version`. `plugin.json`'s `version` equals `package.json`'s, and its `license` is `MIT AND CC-BY-4.0`.
- `plugins/izzy-ds/hooks/hooks.json` equals `pluginHooksJson()`.
- **Hygiene: the plugin copy matches the skill.**
  - `plugins/izzy-ds/` holds exactly `.claude-plugin/plugin.json`, `hooks/hooks.json` and `skills/izzy-ds/**`, and no path under it is a symlink.
  - The files under `plugins/izzy-ds/skills/izzy-ds/` and under `skills/izzy-ds/` are the same list, and each pair is byte-identical.
  - On a difference, the message names the first differing path and `npm run sync:plugin-skill`.
- `sync-plugin-skill.mjs`, run on a temp repo (test inputs), copies a new file, rewrites a changed one and removes a stale one. A symlink under `skills/izzy-ds/` makes it exit 1 with nothing written.
- There is no `SKILL.md` at the repo root. The skills CLI's root-level locations (`skills/`, `skills/.curated/`, `skills/.experimental/`, `skills/.system/`, `.claude/skills/`, `.agents/skills/`) hold only `skills/izzy-ds/SKILL.md`. The one other `SKILL.md` outside `examples/` is the plugin's copy, which has the same name. Example repos under `examples/` are not root locations.
- There is no `CLAUDE.md` in `plugins/izzy-ds/`. Validate warns about one at a plugin root, which fails `--strict`. The repo root is now only the marketplace root.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run test/repo`
Expected: FAIL.

- [ ] **Step 3: Write the files, the script and the CI job, then run `npm run sync:plugin-skill`**

- [ ] **Step 4: Run the tests**

Run: `npx vitest run test/repo`
Expected: PASS, Plan 0's hygiene test included, which checks the new `ci.yml` job.

The validator itself runs in CI (the `plugin` job), as Global Constraints say. Running it locally is optional: `npx --yes -p @anthropic-ai/claude-code@2.1.310 claude plugin validate . --strict && npx --yes -p @anthropic-ai/claude-code@2.1.310 claude plugin validate plugins/izzy-ds --strict`. The last line of each run then reads `Validation passed`.

- [ ] **Step 5: Commit**

```bash
git add .claude-plugin plugins scripts/sync-plugin-skill.mjs package.json .github/workflows/ci.yml test/repo/plugin.test.ts
git commit -m "feat(dist): Claude Code plugin marketplace with impeccable dependency"
```

### Task 20: The release workflow, the native manifest and README install instructions

> **2026-12-05, review 1 of PR #80:** the single `publish` job below became three: `verify`, `pack` (builds, tests, unpacks the native archives through `scripts/unpack-native.mjs`, writes and checks the manifest, packs and smoke-tests one tarball, no id-token) and `publish` (no checkout, no repository code: downloads that tarball, checks its sha256 and publishes it). A native job is now listed in `pack.needs`, not `publish.needs`, and packs its folder with `tar --format=ustar -cf native-<p>.tar native-dist/<p>` (`COPYFILE_DISABLE=1` before it on macOS). `docs/releasing.md` and `test/repo/release.test.ts` hold the shape as built.

**Files:**
- Create: `.github/workflows/release.yml`, `scripts/write-native-manifest.mjs`, `scripts/check-release-version.mjs`, `docs/releasing.md`
- Modify: `README.md`
- Test: `test/repo/release.test.ts`

**Interfaces:**
- Consumes: `ACTION_PINS` (Task 6), in the test.
- `scripts/write-native-manifest.mjs [--check]` is plain ESM, repo tooling outside `src/`, and follows the contract Plan 5 Task 4 states:
  - It writes `native-dist/manifest.json` as Plan 0's `NativeManifest`: `{ "version": 1, "files": { "native-dist/<rel>": "sha256:<hex>" } }`, with keys sorted, covering every file under `native-dist/` except the manifest itself.
  - `--check` exits 1 and lists each mismatch.
  - With no native files yet (0.1), it writes `{ version: 1, files: {} }`.
  - Plan 3 creates the script so that 0.1 can release; Plans 5–6 then modify it rather than create it.
- `scripts/check-release-version.mjs <tag>` exits 1 unless the tag is `v<version>`, and `<version>` matches `package.json`, `plugins/izzy-ds/.claude-plugin/plugin.json` and the README's `npx --prefix=/ izzy-ds@<version> init` line.

- `release.yml`, exactly:

```yaml
name: release
on:
  push:
    tags: ['v*']
permissions: {}
concurrency:
  group: release
  cancel-in-progress: false
jobs:
  verify:
    if: github.ref_type == 'tag' && github.ref_protected
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version-file: .nvmrc
          package-manager-cache: false
      - run: npm ci
      - run: node scripts/check-release-version.mjs "$GITHUB_REF_NAME"
      - run: npm run typecheck
      - run: npm test
  publish:
    needs: [verify]
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    environment: npm-release
    permissions:
      contents: read
      id-token: write
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version-file: .nvmrc
          registry-url: 'https://registry.npmjs.org'
          package-manager-cache: false
      - run: npm ci
      - run: npm run build
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          pattern: native-*.tar
          merge-multiple: true
          path: native-staging
      - run: for f in native-staging/native-*.tar; do [ -e "$f" ] || continue; tar -xf "$f"; done
      - run: node scripts/write-native-manifest.mjs
      - run: node scripts/write-native-manifest.mjs --check
      - run: npm publish
```

- **The publish sequence is this task's, and Plans 5 and 6 don't change it.** In order: build the package, download every native artifact, unpack each into `native-dist/<platform>/`, write `native-dist/manifest.json`, check it, publish.
  - `actions/download-artifact` v8.0.2 is commit `9000827ccba6bdab643e8b6fd33ac0654aef8333` (checked with `gh api repos/actions/download-artifact/git/ref/tags/v8.0.2` on 2026-10-26; the same pin as Plans 5 and 6). A same-run download needs no token or extra permission. With `merge-multiple: true`, every matching artifact lands in `path`.
  - A pattern that matches nothing downloads zero artifacts and still succeeds: in v8.0.2's `src/download-artifact.ts` only the `name` and `artifact-ids` branches throw on no match, and the run ends with `Total of 0 artifact(s) downloaded`. The unpack loop skips the unexpanded glob. So 0.1, with no native jobs yet, publishes an empty manifest.
  - **Why tar.** download-artifact's README says zipped artifacts come back with every file at `644`, so an executable such as Plan 5's checker binary would lose its executable bit. Each platform job therefore uploads one tar, which keeps modes.
- **The contract for a native job (Plans 5 and 6 add exactly this, plus the job id in `publish.needs`):**
  - Job id `native-<platform>`, `needs: verify`, `permissions: { contents: read }`, a numeric `timeout-minutes`, checkout with `persist-credentials: false`, and no `id-token`, `environment` or `npm publish`.
  - It builds into `native-dist/<platform>/` only, then runs `tar -cf native-<platform>.tar native-dist/<platform>` from the repo root.
  - It uploads with `actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2` and `path: native-<platform>.tar`, `archive: false`, `if-no-files-found: error`. With `archive: false` the file name is the artifact name (upload-artifact v7.0.2 `action.yml`), which the publish job's `native-*.tar` pattern matches.
  - It never writes `native-dist/manifest.json`; only the publish job does.

- The facts behind it:
  - **npm's trusted-publishers docs:**
    - Trusted publishing needs npm 11.5.1 or later and Node 22.14.0 or later.
    - Provenance is automatic, with no `--provenance` flag, and the job needs `id-token: write`.
    - The docs' example sets `registry-url` and turns off package-manager caching in release builds.
  - **Node 24** bundles npm 11.19.1 (nodejs.org dist index, v24.22.1).
  - **GitHub's docs:**
    - `github.ref_protected` is true when branch protections or rulesets cover the triggering ref.
    - Once any permission is set, every unspecified one is `none`.
    - An environment's secrets become available only after its protection rules pass.
- Plans 5–6 add the `native-ios` and `native-android` jobs under the contract above and must keep this task's test passing. They don't edit the publish job's steps.
- **`docs/releasing.md`** is the owner checklist:
  1. Create the environment `npm-release`, with required reviewers, "Prevent self-review" turned on, and deployments limited to tags matching `v*`.
  2. Add a tag ruleset that protects `v*`.
  3. Publish the first release by hand from a clean checkout of its tag (spec §12). A trusted publisher can only be configured on a package that already exists.
  4. On npmjs.com, add the trusted publisher: owner `IZZY-Agency`, repo `izzy-ds`, workflow filename `release.yml`, environment `npm-release`. Its first publish must happen within 2 days.
  5. Set publishing access to "Require two-factor authentication and disallow tokens".
  6. For every release, bump the version in `package.json`, `plugins/izzy-ds/.claude-plugin/plugin.json` and `README.md` together.
- **The README `## Install` section**, each line naming the exact current version:
  - `> Set up izzy-ds in this project: run \`npx --prefix=/ izzy-ds@<version> init\` and follow its instructions.` (spec §9)
  - `npx skills add IZZY-Agency/izzy-ds --skill izzy-ds`, with a note that this route tracks the repo, not a pinned release
  - the plugin route: `claude plugin marketplace add pbakaus/impeccable`, then `claude plugin marketplace add IZZY-Agency/izzy-ds@v<version>`, then `claude plugin install izzy-ds@izzy-ds`. The `owner/repo@ref` pinning form was verified in the plugin CLI reference.
  - a `### Requirements` line: Node ≥ 22.20 on macOS, Linux or Windows. npm, pnpm or Yarn, with Yarn Berry on `nodeLinker: node-modules` or `pnpm`. pnpm and Yarn need an exact `packageManager` field. Bun isn't supported in 0.1.
  - Plan 0's credits line stays.
  - This section covers installation only. Plan 3 writes nothing about the example, so the example's CTA default (the contact pages https://izzy.agency/en/contact/ and https://izzy.agency/fr/contactez-nous/, confirmed by IZZY on 2026-10-28) is recorded where the example is documented.

- [ ] **Step 1: Write the failing tests**

`release.test.ts`:
- `release.yml` triggers only on `push` with `tags: ['v*']`, and its top-level `permissions` deep-equals `{}`.
- `id-token: write` appears only in `publish`, `publish.environment` is `'npm-release'`, and `verify.if` contains `github.ref_protected`.
- Every `uses:` is SHA-pinned, every checkout has `persist-credentials: false`, and every job has `timeout-minutes`. No step uses `cache: npm`.
- The publish job's steps are, in order: checkout, setup-node, `npm ci`, `npm run build`, `actions/download-artifact` with `pattern: native-*.tar`, `merge-multiple: true` and `path: native-staging`, the unpack loop, `node scripts/write-native-manifest.mjs`, `node scripts/write-native-manifest.mjs --check`, `npm publish`.
- Every job other than `verify` and `publish` (none in 0.1) meets the native-job contract: its id is `native-<platform>` and is listed in `publish.needs`, its `permissions` deep-equal `{ contents: 'read' }`, it has no `environment` and no `npm publish` or `write-native-manifest` step, and it has exactly one `actions/upload-artifact` step with `path: native-<platform>.tar` and `archive: false`.
- The unpack loop, run in a temp dir holding one tar of `native-dist/ios/tool` with mode `0755` (a test input), restores the file with its executable bit (`it.skipIf(process.platform === 'win32')`), and run with no tars it exits 0.
- No other workflow file contains `id-token` or `npm publish` (spec §9.6: PR workflows never have publish permissions).
- `write-native-manifest.mjs`, run on a temp dir with two test-input files, writes their sha256s. After one of them changes, `--check` exits 1 and names it.
- `` check-release-version.mjs v${version} `` exits 0 on the current tree, where `version` is read from `package.json` in the test, and `v9.9.9` exits 1.
- The checkout and setup-node `uses:` values in `release.yml` and in `ci.yml` equal `ACTION_PINS.checkout.uses` and `ACTION_PINS.setupNode.uses` (Task 6), so a pin bump can't miss a file.
- The README contains `npx --prefix=/ izzy-ds@<package version> init`, no `@latest`, and the sentence `Bun isn't supported in 0.1`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/repo/release.test.ts`
Expected: FAIL.

- [ ] **Step 3: Write the files**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/repo`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add .github/workflows/release.yml scripts docs/releasing.md README.md test/repo/release.test.ts
git commit -m "feat(dist): trusted-publishing release workflow and pinned install instructions"
```

### Task 21: The per-edit hook, `izzy-ds hook` (after Plan 2 merges and Task 17)

**Files:**
- Create: `src/lifecycle/hook/input.ts`, `src/lifecycle/hook/run.ts`, `src/cli/commands/hook.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/hook.test.ts`

**Interfaces:**
- Consumes: `runCheck`, `RunCheckExtras`, `CheckReport` (Plan 2 `src/check/run.ts`, `report.ts`); `verifyTrust`, `pinnedInstallProblem` (Task 17); `isKitHookHandler` and `cliCommand` (Task 2).
- Produces:

```ts
// hook/input.ts
export type HookAgent = 'claude-code' | 'codex';
export function editedFiles(agent: HookAgent, input: unknown): string[];   // absolute paths
// hook/run.ts
export interface HookRequest { agent: HookAgent; source: 'project' | 'plugin'; stdin: string }
export interface HookDeps {
  runCheck: (opts: RunCheckOptions, extras?: RunCheckExtras) => Promise<CheckReport>;   // default: Plan 2's runCheck
  verifyTrust(root: string): Promise<TrustStatus>;
  pinnedInstallProblem(root: string): Promise<string | null>;
}
export async function runHook(req: HookRequest, deps: HookDeps): Promise<{ stdout: string; exitCode: 0 }>;
```

- **Input.** stdin is capped at 32 MiB.
  - Claude Code: `tool_input.file_path`, as in the verified PostToolUse `Write` example. `Edit` has the same field.
  - Codex: `apply_patch` puts the patch in `tool_input.command` (Codex hooks docs). The paths come from the `*** Add File: `, `*** Update File: ` and `*** Move to: ` lines, following the grammar in `openai/codex` `codex-rs/core/assets/tools/apply_patch.lark`, resolved against `cwd`.
- **Flow.** Each check either stops silently or continues to the next:
  1. Keep only `.swift` and `.kt` files. If none are left, print nothing; web files are impeccable's hook.
  2. Walk up from `cwd` to the directory with `.izzy-ds/config.json`, and keep only files inside it (`resolveInside`).
  3. Under `--source plugin`, when `.claude/settings.json` already has a handler `isKitHookHandler` matches (Task 5's exact project handler, so a handler that only mentions the marker can't silence the plugin check), print nothing.
  4. If `pinnedInstallProblem` returns a problem, emit it as a `systemMessage` and stop: `verifyTrust` and `runCheck` are not called.
  5. If `verifyTrust` is not trusted, emit `systemMessage`: `izzy-ds hook suspended: <reasons>. Ask the developer to run <cli> trust in a terminal.`, where `<cli>` is `cliCommand(root, config.packageDir)`. Nothing else runs.
  6. Otherwise call `runCheck({ root, tier: 'edit', scope: { all: false, files, components: [] }, stages: ['source'] }, { readOnly: true })`. `readOnly` keeps the developer's `.izzy-ds/cache/last-report.json`, which `check --accept` reads.
     - Every executable this run can reach has been digested at step 5: the package's native files, and through Plan 0's `trustExecutables` Plan 5's SwiftLint and both of Plan 6's detekt engines. Plan 6's v2 engine runs only for files v1 can't parse.
     - Missing tools, such as an unfetched JAR or no JDK 21 (`compat.json` `java: "21"`), come back as Plan 6's `error` units. The hook shows them in the `systemMessage`.
- **Output** is the same JSON for both agents. Both shapes are verified: Claude Code PostToolUse, and Codex, which accepts `hookSpecificOutput.additionalContext` and `systemMessage` but ignores plain stdout. The exit code is always 0.
  - **Findings and blocking units** (`evaluation.newFindings`, `observed`, `blockingFails` and `blockingNotRun`) go in `{ "hookSpecificOutput": { "hookEventName": "PostToolUse", "additionalContext": "<text>" } }`. The text has:
    - the header `izzy-ds edit-tier check (advisory; CI is authoritative): <n> findings`
    - one line per finding, `<file>:<line> <rule> <message>`, up to 20
    - one line per `evaluation.blockingFails` unit, `FAIL <unit> <detail>` (a blocking fail with no findings; `detail` is the unit's `detail`, or `-` when absent)
    - one line per `evaluation.blockingNotRun` unit, `NOT-RUN <unit> <detail>`
    - the last line `Use registry tokens (specs/index.md) or propose a token change.`
  - `evaluation.errors` go in a `systemMessage`.
  - When `evaluation.skippedLocally` is non-empty and `additionalContext` is printed, a final line `<n> checks run in CI only` is added. It is information only.
  - A run is clean only when `evaluation.exitCode === 0` and `newFindings`, `blockingFails`, `errors` and `blockingNotRun` are all empty. A clean run with no `observed` findings prints nothing.

- [ ] **Step 1: Write the failing tests**

The stdin fixtures are test inputs shaped like the verified examples.
- `editedFiles` returns the Claude `Write` `file_path`, and a Codex patch's added and updated files, not its deleted ones.
- A Windows `file_path` such as `C:\\repo\\Sources\\A.swift` (a test input) resolves inside a root of `C:\\repo` and reaches `runCheck` as the POSIX `Sources/A.swift`. This case is `it.skipIf(process.platform !== 'win32')`, because elsewhere it is a relative path; the `windows-latest` leg runs it.
- A `.tsx` edit doesn't call `runCheck` and prints nothing.
- A `.swift` edit in a trusted repo calls `runCheck` once, with `tier: 'edit'`, `stages: ['source']` and `readOnly: true`. It prints `additionalContext` listing the stub report's finding.
- A stub report with exit code 1, one `blockingFails` unit and no findings prints `additionalContext` with its `FAIL <unit> <detail>` line. A stub report with exit code 0 and every list empty prints nothing.
- In an untrusted repo (a native digest changed after trust, Review Focus 5), `runCheck` isn't called, and `systemMessage` names the changed file.
- A version range in `package.json` gives the pin problem as `systemMessage`, and neither `verifyTrust` nor `runCheck` is called.
- The suspended message names `<cliCommand(...)> trust`, and no hook output matches `/npx izzy-ds(?!@\d)/`.
- `--source plugin` with the project hook present prints nothing.
- A file outside the root is ignored.
- Every path exits 0. Malformed stdin prints nothing and exits 0.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/hook.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`hook --agent <claude-code|codex> [--source project|plugin]` reads stdin and calls `runHook` with the default deps.

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/hook.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/hook src/cli test/lifecycle/hook.test.ts
git commit -m "feat(lifecycle): trusted, pinned, edit-tier hook for Claude Code and Codex"
```

### Task 22: `izzy-ds doctor` (after Plan 2 merges)

**Files:**
- Create: `src/lifecycle/doctor.ts`, `src/cli/commands/doctor.ts`
- Modify: `src/cli/program.ts`
- Test: `test/lifecycle/doctor.test.ts`

**Interfaces:**
- Consumes: `runCheck`, `CheckReport` (Plan 2); `BASELINE_PATH` (Plan 2 `src/check/baseline.ts`); `loadRegistry`, `homeLayout`, `requiredStandardTokens`, `ConfigError` (Plan 0); Task 2 (`kitVersion`, `cliCommand`, `loadManifest`, `loadJournal`, `HOOK_HOSTS`, `isKitHookHandler`); Tasks 4, 9, 12 and 17; `semver` (added in Task 14); `lifecycleStub` (Task 1, tests).
- Produces:

```ts
export interface DoctorItem {
  area: 'outputs' | 'specs' | 'tokens' | 'versions' | 'hooks' | 'trust' | 'home' | 'styling' | 'readiness' | 'kit' | 'product' | 'ci-only';
  status: 'ok' | 'problem' | 'info'; message: string;
}
export interface Readiness { scope: Scope; level: Level; next: Level | null; ready: boolean; blockers: string[] }
export function readiness(config: Config, report: CheckReport, baselineExists: boolean, renderedEvidence: CheckReport | null): Readiness[];
  // renderedEvidence: a whole-repo report that ran the rendered stage (doctor --rendered passes its own report; Task 23 the last full check)
export function renderedBlockers(evidence: CheckReport | null, scope: Platform): string[];   // [] when the rendered stage ran cleanly for scope
export async function runDoctor(root: string, opts: { rendered: boolean; offline: boolean }, deps: { runCheck?: typeof runCheck; adapters: readonly Adapter[]; git?: GitRunner; pkgRoot?: string }): Promise<DoctorItem[]>;
```

- `doctor` covers everything in spec §9.5 and is read-only. It makes one `runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['freshness','spec','source', …(rendered ? ['rendered'] : [])] }, { readOnly: true })` call, then reports these areas:
  - **outputs and specs:** units from the freshness and spec stages
  - **tokens:** each of Plan 0's `requiredStandardTokens(config.outputs)` (with `size.target.<p>` only for `p` in `outputs`) that has no token in the registry at `homeLayout(config).registryRoot` is a `problem`: `required standard token <name> is missing from the registry (<purpose>)`. One `ok` item when none is missing. When the registry can't be loaded, the area is skipped; the outputs area reports that.
  - **versions:**
    - the `<p>:compat:<tool>` error units, from Plan 2's `compareTools` step
    - `checkImpeccableRecord`: each agent's installed impeccable bundle against the manifest's record (drift is an error naming both versions; not recorded is a note), never against compat
    - `manifest.kit` against `kitVersion()`, with the advice `run <cliCommand(root, packageDir)> update`
  - **hooks:** a handler `isKitHookHandler` matches in each `HOOK_HOSTS` file that exists, and impeccable's hook files from its table
  - **trust:** `verifyTrust`
  - **home:** for a consumer, whether it is behind its home, from `listHomeTags` and `semver`. Skipped with `--offline`.
  - **styling:** each adapter's `scan().unsupported` (spec §7.1a)
  - **readiness:** the rules below
  - **kit:** each `manifest.files` path whose current digest differs from the manifest (`<path> modified locally`), and a pending journal transaction
  - **product:** for home and both, `PRODUCT.md`'s product-facts block against `productFactsBlock(config)` (spec §4.1). A consumer's PRODUCT.md is the home's copy.
  - **ci-only:** each `evaluation.skippedLocally` unit as `info`: `<unit> runs in CI only`
- **Readiness rules** (spec §9.2 step 5):
  - `observe → baseline` is ready when `BASELINE_PATH` exists, the scope has no `observed` or `newFindings`, and every `not-run` unit is listed in `gaps`.
  - `baseline → strict` is ready when the scope's `Evaluation` at `strict` has `exitCode` 0, not when its raw outcomes look clean. That `Evaluation` is Plan 0's `evaluate` of the scope's units in `report.results`, with the policy `{ level: 'strict', gaps: [] }`, the report's baseline (a finding counts as baselined when no finding with its `id` is in `report.evaluation.newFindings` or `observed`) and `{ ci: isCI() }`. So a `pass` unit carrying findings blocks, and a `not-run` unit blocks even when it carries findings. Its `skippedLocally` units don't block; they are listed as `verify in CI`. For a platform scope it also needs `renderedBlockers(renderedEvidence, scope)` to be empty, because spec §9.2 step 5 asks for galleries that exist and render.
  - Blocker texts: `<n> failing unit` (or `units`), counting the units with a finding in `newFindings` and the `blockingFails` units; `error: <unit>` for each `errors` unit; and `not-run: <unit>` for each `blockingNotRun` unit. They are de-duplicated, so a unit two rules see is listed once.
  - **`renderedBlockers(evidence, p)`:**
    - `evidence` is `null`, its `tier` is `edit`, `evidence.scope.all` is false, or `evidence.stages` lacks `'rendered'`: `['rendered checks not run (run a full izzy-ds check, or doctor --rendered)']`.
    - Otherwise one `not-run: <unit>` for each result with `scope === p`, `stage === 'rendered'` and outcome `not-run` that isn't in `evidence.evaluation.skippedLocally`. At `strict` every such unit blocks, whatever the scope's `gaps` say.
  - `doctor` passes `renderedEvidence` = its own report when `--rendered` is set, else `null`.
- The CLI prints the items, or JSON with `--json`. It returns 0 with no `problem`, 1 with one, and 2 when `runCheck` throws (`ConfigError` or `BaselineError`). No item names an unversioned `npx izzy-ds`.

- [ ] **Step 1: Write the failing tests**

On a set-up repo with a stub `runCheck` returning literal `CheckReport`s:
- a stale freshness unit gives an `outputs` problem
- **tokens**, with registries written as test inputs:
  - `outputs: ['web','android']` and a registry holding every required name except `color.status.error` and `size.target.android` gives exactly two `tokens` problems, naming those two
  - `outputs: ['web']` and a registry with every required name except `size.target.ios` and `size.target.android` gives one `tokens` `ok` item and no problem
  - a consumer reads the registry at `.izzy-ds/home/tokens-dist/registry.json`, and with `outputs: []` no `size.target.<p>` is required
  - with no registry file, there is no `tokens` item
- a `web:compat:stylelint` error unit gives a `versions` problem with its detail
- a removed izzy-ds hook entry gives a `hooks` problem
- an untrusted repo gives a `trust` problem
- a fake `GitRunner` listing `izzy-ds-home@0.2.0`, against a pin of `0.1.0`, gives `home` behind
- `lifecycleStub('web', { scan: { unsupported: ['styled-components'] } })` shows `styled-components` under `styling`
- changing `locales` without updating the product-facts block gives a `product` problem
- a `skippedLocally` unit gives an `info` item under `ci-only`, does not block strict readiness, and leaves the return code at 0
- `readiness` passes each rule above, and fails with the named blocker
- `baseline → strict` is not ready, with blocker `1 failing unit`, when the scope's only unit is a `pass` unit carrying a finding; and not ready, with `not-run: <unit>`, when it is a `not-run` unit whose finding is baselined
- `renderedBlockers`: `null` gives the `rendered checks not run` blocker, and so does a report without the `rendered` stage. A whole-repo report with a `not-run` `web:coverage:Button/disabled` (stage `rendered`) gives `not-run: web:coverage:Button/disabled`, even when `gaps` lists it. The same unit in `evaluation.skippedLocally` gives `[]`.
- **exit codes:** `doctorCommand` returns 1 when one item is a `problem`, and 2 when the stub `runCheck` throws `new ConfigError('platforms.web.level', 'invalid level')` (a test input)
- **kit:** a kit file edited after apply gives the `kit` problem `<path> modified locally`, and a pending journal transaction gives a `kit` problem
- **versions:** a `manifest.kit` of `9.9.8` (a test input) against `kitVersion()` gives a `versions` problem whose advice is `run <cliCommand(...)> update`, matching no `/npx izzy-ds(?!@\d)/`
- **read-only:** the sha256 of every file in the repo and in the trust dir is identical before and after `runDoctor`, and the stub records `readOnly: true`

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/doctor.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run them to verify they pass**

Run: `npx vitest run test/lifecycle/doctor.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/doctor.ts src/cli test/lifecycle/doctor.test.ts
git commit -m "feat(lifecycle): read-only izzy-ds doctor"
```

### Task 23: Recording the adopt baseline and raising levels (after Task 22)

**Files:**
- Create: `src/lifecycle/adopt/baseline.ts`
- Modify: `src/lifecycle/adopt/levels.ts`, `src/cli/commands/adopt.ts`, `test/lifecycle/adopt.test.ts` (the old raising refusal, Step 2)
- Test: `test/lifecycle/baseline.test.ts`

**Interfaces:**
- Consumes: `runCheck`, `CheckReport`, `LAST_REPORT_PATH` (Plan 2 `src/check/run.ts`); `withAccepted`, `serializeBaseline`, `BASELINE_PATH`, `REASON` (Plan 2 `src/check/baseline.ts`); `readiness`, `renderedBlockers` (Task 22); `planLevelChange` (Task 13).
- Produces:

```ts
export async function baselineSnapshot(root: string, reason: string, date: string, run?: typeof runCheck): Promise<string>;
export async function planAdoptBaseline(root: string, opts: { reason: string; date: string }, deps?: { runCheck?: typeof runCheck; pkgRoot?: string }): Promise<Plan>;
// levels.ts, changed from Task 13: deps gains runCheck
export async function planLevelChange(root: string, change: { scope: Scope; to: Level; reason: string; date: string }, deps?: { runCheck?: typeof runCheck; pkgRoot?: string }): Promise<Plan>;
```

- **Raising a level** (spec §7.1, §9.2 step 5). `planLevelChange` raises only:
  - with a `reason` matching Plan 2's `REASON` (`<who>: <why>`), recorded in the `levelChanges` entry, as for lowering (Task 13). A missing or malformed `--reason` returns 2 before any check runs.
  - one level at a time, to the scope's `next` level. Anything else throws `PlanError('invalid')`: `raise one level at a time: <scope> is <level>, next is <next>`.
  - when `readiness(config, report, baselineExists, renderedEvidence)` marks that scope `ready`, with `report` from `deps.runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['freshness','spec','source'] }, { readOnly: true })`. Otherwise it throws `PlanError('invalid')`, listing the blockers.
  - for a raise to `strict` of a platform, `renderedEvidence` is the last full check report: Plan 2's `LAST_REPORT_PATH` read with `readTextSafe` and `JSON.parse`, or `null` when it is absent or unreadable. So the raise needs a whole-repo `izzy-ds check` that ran the platform's rendered stage with no blocking `not-run` (Task 22's `renderedBlockers`). For other raises it is `null` and unused.

- **SwiftLint severity on a raise.** A raise of the `ios` scope regenerates the kit `.izzy-ds/ios/swiftlint.yml` exactly as Task 13's lowering does (the same helper in `levels.ts`, with the new level): `strict` gives `severity: error`. The regeneration is part of the same plan as the `levelChanges` entry, so a failed readiness gate changes neither. `adopt --baseline` (`observe` → `baseline`) leaves the severity at `warning`, so it plans no ios regeneration beyond what the first install already wrote.
- **`baselineSnapshot`** calls `runCheck({ root, tier: 'pr', scope: { all: true } }, { readOnly: true })`.
  - If the report has error units, it refuses: `the baseline can't be recorded while checks error: <units>`. Errors are never baselineable, and recording over them would miss findings.
  - Otherwise it returns `serializeBaseline(withAccepted({ version: 1, entries: [] }, report.findings, reason, date))`.
- **`adopt --baseline --reason "<who>: <why>"`** (spec §9.2 step 3, §7.5) plans:
  - a project `create` of `BASELINE_PATH` from `baselineSnapshot`. If a baseline exists, it throws: `a baseline exists; prune it with izzy-ds check --update-baseline`.
  - one config `integrate` that moves every `observe` scope to `baseline`, with a `levelChanges` entry for each
- **`adopt --level <scope>=strict`** goes through the readiness gate.

- [ ] **Step 1: Write the failing tests**

- With a stub report holding two fail findings, the plan creates a baseline that Plan 2's `parseBaseline` accepts, with both ids. It moves `core` and `web` from `observe` to `baseline`, with the reason.
- A report holding an error unit throws.
- A second run throws.
- `--level web=strict` from `baseline`, with `--reason "Sergey: baseline is empty"` (a test input):
  - throws, listing `1 failing unit`, when the stub report has one `fail` for `web`
  - throws, naming `rendered checks not run`, when every unit passes but `LAST_REPORT_PATH` is absent, or holds a report without the `rendered` stage
  - throws, naming `not-run: web:coverage:Button/disabled`, when `LAST_REPORT_PATH` holds a whole-repo report with that rendered `not-run` unit
  - plans the change when every unit passes and `LAST_REPORT_PATH` holds a whole-repo report whose `web` rendered units all pass. The `levelChanges` entry is `{ scope: 'web', from: 'baseline', to: 'strict', reason: 'Sergey: baseline is empty', date }`.
- `--level ios=strict` from `baseline`, with `--reason "Sergey: baseline is empty"` (a test input), a stub report where every `ios` unit passes and a `LAST_REPORT_PATH` whose `ios` rendered units all pass, plans the config `integrate` and a kit `create` of `.izzy-ds/ios/swiftlint.yml` whose `contents` equal `swiftlintConfigYaml('error')` (all seven `severity: error`, none `warning`), replacing the `swiftlintConfigYaml('warning')` copy on disk. This is the raise-to-`strict` severity test; when readiness blocks the raise, no steps are planned and the file is unchanged.
- `--level web=strict` without `--reason` returns 2 naming `--reason`, and the stub `runCheck` is not called.
- `--level web=strict` from `observe` throws `raise one level at a time`.
- `--level web=baseline` from `observe`, with a reason and a baseline file, plans the change when readiness passes, without reading `LAST_REPORT_PATH`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run test/lifecycle/baseline.test.ts test/lifecycle/adopt.test.ts`
Expected: FAIL. This step also updates Task 13's raising test in `adopt.test.ts`: a raise with a reason now reaches the readiness gate instead of the Task 23 message.

- [ ] **Step 3: Implement**

- [ ] **Step 4: Run the full suite, type check and build**

Run: `npx vitest run && npx tsc --noEmit && npm run build && node dist/cli/index.js --help`
Expected: all PASS. The help lists `init`, `adopt`, `apply`, `sync`, `update`, `migrate`, `doctor`, `remove`, `trust` and `hook`, beside Plans 1–2's `build`, `check` and `attest`.

- [ ] **Step 5: Commit**

```bash
git add src/lifecycle/adopt src/cli test/lifecycle/baseline.test.ts test/lifecycle/adopt.test.ts
git commit -m "feat(lifecycle): record the adopt baseline and gate level raises on readiness"
```
