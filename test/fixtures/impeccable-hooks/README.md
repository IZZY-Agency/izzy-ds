# impeccable-hooks fixture

The hook files the real installer wrote, byte for byte: `npx impeccable@4.7.0 install -y --providers=<claude|codex|cursor> --scope=project`,
run on macOS (arm64) on 2026-12-27, one empty `git init` directory per agent. Cursor was not installed on that machine; the installer writes its file anyway.
They are never edited by hand and never built from the kit's own table (`IMPECCABLE_RELEASES`), so that a test can find the table wrong.

- `<agent>.fresh.json`: the file after an install where there was none.
- `<agent>.from-empty.json`: the file after an install over one holding `{}`.
- `codex.izzy-ds-only.json`: the file izzy-ds writes where Codex has none (`hookConfigStep`), before impeccable's install.
- `codex.from-izzy-ds-only.json`: that same file after the install.
- `codex.izzy-ds-in-empty.json` and `codex.from-izzy-ds-in-empty.json`: the same two, where Codex's file held `{}` when izzy-ds added its hook.
- `declined.config.local.json`: the `.impeccable/config.local.json` the installer wrote when its question "Install the design hook?" was answered `n` (the same for the three agents).

The hook files are `.claude/settings.local.json` (claude-code), `.codex/hooks.json` (codex) and `.cursor/hooks.json` (cursor). No Windows run was made.
