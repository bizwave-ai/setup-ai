# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An interactive CLI that sets up the harness of AI coding agents: it installs hooks, rules,
skills, agents, settings and MCP config. Targets: Claude Code (`~/.claude`, `.claude/`),
Codex (`~/.codex/config.toml`, `AGENTS.md`), Gemini CLI (`~/.gemini/settings.json`,
`GEMINI.md`) and multiple Claude config dirs (`CLAUDE_CONFIG_DIR`, ccs instances).

Files in `payload/` are **content the CLI installs** into a user's harness, not instructions
for working on this repo.

## Stack

- TypeScript, ESM only (`"type": "module"`), Node >= 22, pnpm (never npm/npx; use `pnpm dlx`)
- `@clack/prompts` for all interactive UI (select, multiselect, group wizards, spinner,
  `tasks`, `taskLog`), `tinyexec` for running commands, `commander` for flags
- Pin `@clack/prompts` to an exact version: minor releases have shipped regressions

## Commands

- `pnpm dev` runs `node src/cli.ts` directly via Node's type stripping, so source must use
  erasable syntax only: no `enum`, `namespace` or constructor parameter properties, and
  relative imports keep the `.ts` extension.
- `pnpm check` runs typecheck (`tsc` from TypeScript 7), Biome and Vitest; run it before
  committing. `pnpm format` applies Biome fixes.
- `pnpm build` bundles to `dist/cli.mjs` with tsdown.

## Design rules

- Every prompt has a flag/config equivalent plus `--yes`; when `!process.stdout.isTTY`,
  never prompt. Agents and CI run this CLI too.
- Check `p.isCancel()` after every prompt; on Ctrl+C during a task, kill the child process
  and leave no half-written files (write to a temp file, then rename; back up before
  overwriting).
- Merging into existing config (`settings.json`, `config.toml`) must be idempotent and keep
  keys the CLI does not own. Running the CLI twice changes nothing the second time.
- File operations go through `node:fs` with `os.homedir()` and `path.join`, not shell
  commands, so they work on Windows.
- Keep the change plan (what would be written where) a pure function separate from the UI,
  so it can be unit-tested and shown with `--dry-run`; clack has no testing helper.
- Global items go to every config dir `findConfigDirs` returns: the default one (or
  `$CLAUDE_CONFIG_DIR`) and each `~/.ccs/instances/*`. Plugins and MCP servers install per
  dir through `CLAUDE_CONFIG_DIR`; files are written once per real dir, found through the
  `settings.json` symlink; tools and skills install once.
- Write through symlinks, never over them: ccs instances link `settings.json`, `CLAUDE.md`
  and `rules/` to a shared dir.
- Rules ship as fragments in `payload/claude-md/`, each written as its own marked section
  of `CLAUDE.md`. `payload/rules/` holds only path-scoped rules, which work only from there.
- MCP header values come from environment variables at install time and reach
  `claude mcp add-json` on stdin. Keep them out of the plan, log lines and arguments.
- Nothing personal goes into `payload/` or the catalog. A user's own MCP servers and skills
  belong in the `--config` profile they keep elsewhere. Their personal `CLAUDE.md` section
  is `personal.md` beside that profile (or `~/.config/setup-ai/` without one), written by an
  interview: `claude -p` with `payload/setup-ai/interview.md` as the system prompt and
  `--json-schema` for each turn, continued with `--resume`. An existing `personal.md` is
  reused without asking; `--interview` asks again.
- Catalog skills install from their source repos with the `skills` CLI; never copy a skill
  into `payload/`.
- The zvec-grep embedding model is recommended from the machine (Apple Silicon, RAM, cores)
  and whether repos hold non-English text, then set with `zg --config model set … --default`.
- Mark items that need one OS with `platforms`; the plan lists what this OS skips.

## Commits

Conventional Commits (`feat:`, `fix:`, `chore:` …). Code, comments, commits and docs in
English.
