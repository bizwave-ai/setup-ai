# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An interactive CLI that sets up the harness of AI coding agents: it installs hooks, rules,
skills, agents, settings and MCP config. Targets: Claude Code (`~/.claude`, `.claude/`),
Codex (`~/.codex/config.toml`, `AGENTS.md`), Gemini CLI (`~/.gemini/settings.json`,
`GEMINI.md`) and multiple Claude config dirs (`CLAUDE_CONFIG_DIR`, ccs instances).

Markdown files in the repo root other than this one and `README.md` (e.g. `save-context.md`,
`tool-hygiene.md`) are **payload the CLI installs** into a user's harness, not instructions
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

## Commits

Conventional Commits (`feat:`, `fix:`, `chore:` …). Code, comments, commits and docs in
English.
