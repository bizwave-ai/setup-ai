# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An interactive CLI that sets up the harness of AI coding agents: it installs hooks, rules,
skills, settings and MCP config. Targets: Claude Code (`~/.claude`, `.claude/`, and
multiple config dirs through `CLAUDE_CONFIG_DIR` and ccs instances), Codex (`~/.codex` or
`$CODEX_HOME`) and oh-my-pi (`~/.omp/agent` or `$PI_CODING_AGENT_DIR`). Codex and oh-my-pi
support shared instructions and scoped engineering rules in projects.

Files in `payload/` are **content the CLI installs** into a user's harness, not instructions
for working on this repo.

## Stack

- TypeScript, ESM only (`"type": "module"`), Node >= 24, pnpm (never npm/npx; use `pnpm dlx`)
- Use the pinned `tui` SDK for interactive screens and `tui/prompt` for inline choices and spinners.
  Use `tinyexec` for running commands and `commander` for flags.
- Keep catalog previews in Polish and English in `src/ui/copy.ts`. Test navigation with `createTestApp`.

## Commands

- `pnpm dev` runs `node src/cli.ts` directly via Node's type stripping, so source must use
  erasable syntax only: no `enum`, `namespace` or constructor parameter properties, and
  relative imports keep the `.ts` extension.
- `pnpm check` runs typecheck (`tsc` from TypeScript 7), Biome and Vitest; run it before
  committing. `pnpm format` applies Biome fixes.
- `pnpm build` bundles to `dist/cli.mjs` with tsdown.
- `pnpm eval:testing-rules` (with `EVAL_TOKEN`) runs headless Claude Code with and without
  the testing rules on a fixture repo; `evals/testing-rules/README.md` explains it. Run it
  after changing `payload/claude-md/tests.md` or `payload/rules/tests.md`. It installs no
  plugins, so `test-writing` is not measured.

## Design rules

- Every prompt has a flag/config equivalent plus `--yes`, except the missing MCP key question,
  which only `SETUP_AI_FIRECRAWL_REF` answers, for Firecrawl; when `!process.stdout.isTTY`,
  never prompt. Agents and CI run this CLI too.
- Handle cancellation after every prompt; on Ctrl+C during a task, kill the child process
  and leave no half-written files (write to a temp file, then rename; back up before
  overwriting).
- Merging into existing config (`settings.json`, `config.toml`) must be idempotent and keep
  keys the CLI does not own. Running the CLI twice changes nothing the second time.
- File operations go through `node:fs` with `os.homedir()` and `path.join`, not shell
  commands, so they work on Windows.
- Keep the change plan (what would be written where) a pure function separate from the UI,
  so it can be unit-tested and shown with `--dry-run`.
- Global items go to every config dir `findConfigDirs` returns: the default one (or
  `$CLAUDE_CONFIG_DIR`) and each `~/.ccs/instances/*`. Plugins and MCP servers install per
  dir through `CLAUDE_CONFIG_DIR`; files are written once per real dir, found through the
  `settings.json` symlink; tools and skills install once. An output style is written to each
  distinct `output-styles` dir, since instances sharing `settings.json` may not share that one.
- Write through symlinks, never over them: ccs instances link `settings.json`, `CLAUDE.md`
  and `rules/` to a shared dir.
- Every file write goes through `writeFileAtomic` with the run's backup set: one
  `.bak-setup-ai` copy per managed path, kept while items install and removed by
  `removeInstallBackups` only after every item succeeded. A failed or interrupted run keeps
  the copies; there is no automatic rollback.
- Rules ship as fragments in `payload/claude-md/`, each written as its own marked section
  of `CLAUDE.md`. `payload/rules/` holds only path-scoped rules, which work only from there.
  Each rule's frontmatter carries `paths` for Claude, the same list as `globs` for oh-my-pi,
  and a single-quoted `description` saying when to read it, which Codex's list quotes.
  A rule a cc-toolkit plugin covers for Claude (`rules/tests.md`, by `test-writing`) names it
  in `coveredByPlugin` (a list of `{ file, plugin }`): Claude skips the file when the run
  installs that plugin in the same scope, as teammates lack a plugin one user installed
  globally. Codex and oh-my-pi always get the file, and the `CLAUDE.md` section always stays.
- `wt` and `wt-clean` (which needs `python3`) install together into `~/.local/bin`. An
  unmanaged `wt` blocks the item, since its instruction describes ours; an unmanaged
  `wt-clean` is kept with a warning.
- Project MCP files store environment references. Global Claude MCP header values reach
  `claude mcp add-json` on stdin. Keep them out of the plan, log lines and arguments.
- Nothing personal goes into `payload/` or the catalog. A user's own MCP servers, skills and
  plugins belong in the `--config` profile they keep elsewhere; each entry goes to every
  agent that supports its kind unless its `agents` lists some. Their personal `CLAUDE.md` section
  is `personal.md` beside that profile (or `~/.config/setup-ai/` without one), written by an
  interview: `claude -p` with `payload/setup-ai/interview.md` as the system prompt and
  `--json-schema` for each turn, continued with `--resume`. `evals-<agent>.md` comes from the same
  loop with `payload/setup-ai/evals-interview.md`, `languages.json` and `1password.json`
  from TUI prompts. Global answers replace the corresponding catalog fragments.
  Keep global and project answers in separate drafts until the plan is accepted.
  Evals and personal instructions also support manual input without Claude.
  Saved personal answers are reused for global setup without asking again.
  `--interview [topics]` asks again.
- 1Password service-account commands go to `~/.config/setup-ai/op-functions.sh`, sourced
  from a marked block in `~/.zshrc`, or for bash in `~/.bashrc` (`~/.bash_profile` on
  macOS). `protect-secrets.js` reads the command names from that file, so its path is
  fixed. Token values never pass through the CLI.
- Claude Code settings are `files` items with a `settings` object. The WebFetch
  switch and `attention-kind` support project scope; the switch requires Firecrawl and its rule
  in that scope. Their keys overwrite the user's values; objects such as `env` merge key by key. The plan lists key names, so
  `settings` never holds a secret. `models.json` (TUI prompts, or `--model`,
  `--subagent-model`, `--effort`) adds the model keys; effort goes to `modelSettings`
  under each model's canonical name, because user settings ignore a top-level
  `effortLevel` for current models. A project-only item's `settings` go to the project's
  `.claude/settings.json` instead, as `ai-docs` sets `plansDirectory` there.
- Catalog skills install from their source repos with the `skills` CLI; never copy a skill
  into `payload/`.
- The zvec-grep embedding model is recommended from the machine (Apple Silicon, RAM, cores)
  and whether repos hold non-English text, then set with `zg --config model set … --default`.
- Mark items that need one OS with `platforms`; the plan lists what this OS skips.
- A category with `optIn` is left out of the default `--only`; `recommendedScope` is the
  default global selection, preselected in the prompt, and never overrides a flag, a profile
  or an unchecked box. An item with `requires` is planned only when that category is selected
  too. An item with `partOf` installs with the item it names and has no row of its own.
  Installation is additive: nothing uninstalls or migrates what an earlier run left in a
  project.
- Shared project instructions go to root `AGENTS.md` with a managed `@AGENTS.md` import
  in root `CLAUDE.md`. Keep existing imports and direct links between the two files.
  Store shared scoped rules under `.agents/rules/` and index them in `AGENTS.md`.
  Claude-only projects use `.claude/`.
- Items reach Codex and oh-my-pi only when their `agents` names them; the plan lists what
  each agent skips. oh-my-pi installs compatible Claude-format engineering plugins.
  Collegium runs in Claude only. Codex supports global code-review. Their `CLAUDE.md` sections
  go to `AGENTS.md`, and the path-scoped rules to `~/.agents/rules`: oh-my-pi loads them by
  their `description` and `globs`, Codex finds them listed in its `AGENTS.md`. Codex reads Claude's hook format from
  `hooks.json`; oh-my-pi loads only TypeScript hooks, so `payload/omp/claude-hooks.ts` runs
  the same scripts from `claude-hooks.json`. Their MCP config names the key's variable
  (`env_http_headers`, `${VAR}`) and never holds its value. Skills for both go to
  `~/.agents/skills` globally and `.agents/skills` in a project. Claude uses `.claude/skills`.

## Commits

Conventional Commits (`feat:`, `fix:`, `chore:` …). Code, comments, commits and docs in
English.
