# setup-ai

An interactive CLI that sets up your AI coding agents: rules, hooks, plugins, skills and
MCP servers. It works with Claude Code, including several config dirs through
`CLAUDE_CONFIG_DIR` and ccs instances, Codex and oh-my-pi.

Run it twice and nothing changes the second time. It keeps your own keys in
`settings.json` and `config.toml`, and your own text in `CLAUDE.md`. While it runs, it
keeps a copy of every file it overwrites, with the `.bak-setup-ai` suffix, and removes
those copies when every item succeeded. A failed or interrupted run leaves them, so you
can restore what it replaced.

## Run it

You need Node 24 or newer and pnpm 10.4 or newer. Installing zvec-grep relies on
`pnpm add --allow-build`, which pnpm 10.4 introduced.

```sh
pnpm dlx @bizwave/setup-ai
```

Run it from the project you want to set up.

## What it asks

### Agents, scope and items

Choose one or more agents, then **Project only** or **Global and project**.
Mixed scope also lets you choose Claude profiles when several are available.
Both scopes share a single catalog. The preview shows what each entry does
and which of your agents support it in each scope. Clearing a selection
leaves previously installed files alone.

| Key         | Action                                                                      |
| ----------- | --------------------------------------------------------------------------- |
| ↑ ↓         | Move through the list. Hovering also changes the preview.                   |
| Space       | Toggle one entry or an entire folder. A dash indicates a partial selection. |
| Enter / Esc | Open a folder or go back. Esc on the first screen cancels.                  |
| ← →         | Assign a single entry to the project or globally in mixed mode.             |
| ?           | Expand the preview, including on narrow terminals.                          |
| Tab         | Switch scope, move across a table or accept a field suggestion.             |
| End         | Advance directly in the wizard. Use the visible Back button to return.      |
| F1          | View the session log during configuration and installation.                 |
| F2          | Switch Polish and English during selection.                                 |

The installer checks `SETUP_AI_LANG`, `LC_ALL`, `LC_MESSAGES` and `LANG` in order.
Use `SETUP_AI_LANG=pl pnpm dev` or `SETUP_AI_LANG=en pnpm dev` to override detection.
The language table controls the agent's writing separately. Use ↑ ↓ to select
a row, ← → to change the language and Enter to accept all rows.

In Evals, type directly in a percentage cell. Tab or an arrow saves the limit
and moves to the next cell. Escape discards the edit.

MCP servers default to global in mixed mode. Project installations use
`.mcp.json` for Claude Code, `.codex/config.toml` for Codex and `.omp/mcp.json`
for oh-my-pi. Set the referenced environment variables before starting the agent.
Firecrawl includes a search rule in the same scope. The optional Claude WebFetch
setting follows Firecrawl in the wizard and requires successful installation of
both the server and the rule. Deferring a runtime key keeps WebFetch available
unless it was already disabled. Changing scope does not undo earlier settings.

If global Claude registration needs a key, paste the item UUID from the 1Password menu, skip
that profile, return to the catalog or cancel. Skipping a required server also
skips the search rule for any shared document that would lack coverage.
For unattended Firecrawl setup, set `SETUP_AI_FIRECRAWL_REF=<item-uuid>`
to authorize reading the missing key via an `opp` executable on PATH. Configure the vault in `opp` when using a service account.
The UUID selects the only concealed field. For multiple concealed fields or a
different field type, paste an explicit `op://vault/item/field` reference instead.
Never paste the API key. The installer sends the value over stdin after confirmation.
**Claude stores the header in plaintext in the profile's .claude.json.**
Dry runs never call `opp`. With no compatible registration or key, unattended
global Claude registration fails and setup exits with a nonzero status.

The **AI SDLC** folder contains the phase rule and the five plugins it calls.
Enabling the rule in the wizard brings fd3, code-review, dev-kit, pr-proof and
tester into its scope. Moving or disabling a required plugin disables the rule
and shows a notice. Clearing just the rule keeps the plugins. The rule authorizes
pushing a branch and opening a PR without further confirmation. Profiles and explicit CLI selections use the same dependency rules.

Project-only setup keeps rules and settings in the project. For selected plugins
it also runs the Claude Code and oh-my-pi CLIs with `--scope project`. Both CLIs
can download plugins and update the user's marketplace registry and cache.
Claude's project declarations stay in `.claude/settings.json`. Trust the workspace
before using them. Start Claude after setup or run `/reload-plugins` in a running
session, including after a [background update](https://code.claude.com/docs/en/plugins/install).

Codex supports user-scoped plugin installation. Choose **Global and project**
and move **code-review** to Global to install it for Codex.
Project-only setup skips Codex plugins. The CLI reports those skips in the plan.

Claude-only projects keep instructions in `.claude/CLAUDE.md`. With Codex or
oh-my-pi, shared instructions go into `AGENTS.md` and root `CLAUDE.md` imports them.
Setup keeps existing imports and direct symlinks between those files. If either root
path cannot be used, project-only setup stops before writing. Mixed setup skips the
shared instructions and continues with the remaining items.

Scoped rules go to `.agents/rules/`, with an index in `AGENTS.md`. Claude also gets
native `.claude/rules/` copies when selected, except the Tests rule when the
test-writing plugin installs successfully in that project. **Tests** controls
both the rules and that plugin. Older profiles can use `test-writing` as an
alias for `tests`. If both names occur, use the same scope for them.

**Collegium** is recommended when you select Claude Code alongside Codex or
oh-my-pi. Enable Claude Code mods and decide separately whether Codex or
oh-my-pi may receive code. Both default to off on a new installation. OMP
write runs can execute commands without a sandbox. Skipping a choice preserves
existing preferences. Claude saves plugin options at user scope even during a
project install. For project installs or unsupported configurations, review
the proposed values in the report and use `/plugin configure collegium@cc-toolkit`
only if you want to apply them across that profile.

| Category                | You get                                                                                                               | Keep in mind                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engineering & planning  | Engineering rules, AI docs (`.ai/`), AI SDLC, plan-first, Plannotator, `wt`, `wt-clean` and the wt rule               | AI SDLC supports Claude Code and oh-my-pi with Engineering plugins. Plannotator requires Claude Code. AI docs creates `.ai/plans/` and `.ai/specs/` in the project and sets Claude's `plansDirectory`. Codex and oh-my-pi get global instructions in `AGENTS.md` and scoped rules in `~/.agents/rules`. Codex reads those rules via its `AGENTS.md` index. |
| Context & tool use      | Context-saving and after-compaction rules, fast-jev-compaction, and tool-call hygiene                                 | Tool-call hygiene has shared guidance and agent-specific sections. Other choices are global and Claude-only.                                                                                                                                                                                                                                               |
| Engineering plugins     | fd3, code-review, dev-kit, pr-proof, tester, Collegium, code-story and anti-slop from `grixu/cc-toolkit`              | Claude Code and oh-my-pi support project installs. Codex supports code-review globally. test-writing gives Claude the detailed testing rules, so Claude skips the Tests rule file when both go to the same scope; Codex and oh-my-pi still get it.                                                                                                         |
| Code search (zvec-grep) | The `zg` CLI and the code-index plugin                                                                                | Index each repo later with `/code-index:setup`. Setup asks about the model only when installing `zg` globally.                                                                                                                                                                                                                                             |
| MCP servers             | context7, and firecrawl with a rule to search the web with it                                                         | Global Claude registration requires `$FIRECRAWL_API_KEY`, or a key setup reads through `opp`, unless a compatible registration exists. Codex and oh-my-pi read the variable at launch. context7 works without `$CONTEXT7_API_KEY`, at a lower rate limit.                                                                                                  |
| Skills                  | writing-for-agents, retro, teach, wait-what, humanizer, agent-browser, fireworks-tech-graph and three Obsidian skills | Choose project or global scope per skill. The Agent Browser skill requires its CLI and Chromium. Install the runtime alone globally or use an existing working installation. Linux system libraries may require sudo.                                                                                                                                      |
| Security hooks          | Hooks that block dangerous commands and protect secrets, and a 1Password rule                                         | Claude uses PreToolUse. OMP uses a TypeScript adapter. Codex handles Bash and apply_patch in trusted projects after you approve hooks in `/hooks`.                                                                                                                                                                                                         |
| Conveniences            | stop-sound (macOS only) and a status line                                                                             | The status line is global only.                                                                                                                                                                                                                                                                                                                            |
| Output style            | The attention-kind output style                                                                                       | Claude Code only. Writes the style and sets `outputStyle` in project or user settings. Restart Claude Code to see it. A style you picked earlier with `/output-style` or `/config` in a project still wins there; run `/output-style Attention-kind` in that project to switch.                                                                            |
| Event logger            | A hook event logger                                                                                                   | Recommended global. It records every hook event; leave it out unless you debug hooks.                                                                                                                                                                                                                                                                      |
| Claude Code settings    | Models and effort, subagent limits, compaction, WebFetch off, no attribution, transcript retention                    | Claude Code only. WebFetch can follow a project Firecrawl installation. Other settings are global. Each item sets its keys over your own values in `settings.json`.                                                                                                                                                                                        |

**Git worktrees (wt)** is selected by default on Linux and macOS in mixed scope.
It also installs `wt-clean` (needs `python3`), which removes picked worktrees with their
Docker Compose projects, fd3 `.log` files and `.collegium` directory, across every repository
directly below the current directory when run outside one.
An existing `wt-clean` of your own is kept.
It is unavailable in project-only setup because the commands go in `~/.local/bin`.
Put that directory on `PATH` to invoke `wt`; setup does not change your shell settings.
New branches start from the default branch on `origin`; `--base <ref>` cuts from another
remote branch, local branch, tag or SHA, and `--branch <branch>` names the branch to check
out. Local files come from the main checkout, even when `wt` runs in a linked worktree; the
zvec-grep index comes from the current worktree, or from the main checkout when it has none. Use `WT_INSTALL=1 wt <name>` to install dependencies on a trusted
branch with a `package.json`. By default, creating a worktree does not run `pnpm install`.

### Your personal instructions

The personal profile folder offers your existing `personal.md`, kept beside the profile or in
`~/.config/setup-ai/`. Uncheck it to leave it out. If the file is missing, check the
personal section to draft it before confirming installation. Write it manually
or use a signed-in Claude CLI. Interviews are skipped in quiet mode and on dry runs.
Your answers stay in memory until you accept the plan.
Use `--interview` to rewrite an existing section in an interactive install.

### Rules that ask about you

When you select Language, 1Password or Running evals for a project, the wizard
asks for team preferences. These answers go directly into shared instructions
after confirmation. Project setup can describe existing 1Password commands.
Security hooks read shared wrapper names from `.agents/1password-commands.json`. Global hooks
look for it in the directory the agent runs in and its parents. A later run adds names to that
file and keeps the earlier ones; delete a name there to stop guarding it.
Project setup never requests token values or changes shell startup files.
Each selected agent has separate eval rules. Leave its answer blank to use its defaults.

Global setup saves personal answers to the following files and reuses them on later runs.

- **Running evals** uses a table with an account, five-hour and weekly limits,
  and optional instructions per agent. You can copy values to all agents or
  write custom instructions. A Claude interview is optional. Global files are
  `evals-claude.md`, `evals-codex.md` and `evals-omp.md`. An agent without its own file uses
  `evals.md`, which earlier versions saved for all agents.
- **Language** (`languages.json`): list the languages you work in, separated by commas
  (`Polish, English`, `polski`, `pl`), then pick one for the conversation, commits, PRs,
  code, docs and generated pages.
- **1Password** (`1password.json`): your accounts, and service-account tokens for agents.
  For each token you name a command, such as `opp`, and the CLI writes it to
  `~/.config/setup-ai/op-functions.sh` and sources that file from `~/.zshrc`, or for
  bash from `~/.bashrc` (`~/.bash_profile` on macOS). You export the token yourself as
  `OP_SERVICE_ACCOUNT_TOKEN_<NAME>`; the CLI never sees it. The protect-secrets hook
  treats these commands like `op`. Project-only setup skips the commands.
- **Models** (`models.json`, with the **Models, effort and subagent limits** setting): the
  main model, the subagent model and a default effort for each model they use. Effort is
  saved per model in `modelSettings`, since user settings ignore a top-level
  `effortLevel` for current models. `--model`, `--subagent-model` and `--effort` set
  them over the saved answers without asking.

The answers sit beside `personal.md` and replace the rule's default text in global
installs. Keep these files with your profile to reuse them on a new machine.
Quiet project installs keep the answers already in the project's instructions and use catalog
defaults for the rest. Project interviews ignore personal files.

### Embedding model

The CLI asks whether your repos hold non-English text, then recommends a model for your
machine:

| Model                            | Trade-off                                                               |
| -------------------------------- | ----------------------------------------------------------------------- |
| `local/embeddinggemma-300m`      | Multilingual, good ranking. Fast on Apple Silicon's GPU, slow on a CPU. |
| `local/qwen3-embedding-0.6b`     | Multilingual, best ranking. Indexes about five times slower than Gemma. |
| `local/potion-multilingual-128m` | Multilingual and fast on a CPU, weaker ranking.                         |
| `local/potion-code-16m-v2`       | English code only. Smallest and fastest, weakest ranking.               |

Your pick becomes the default `zg` model on this machine. It sets the search quality and
indexing time for every repo.

### Plan and install

The CLI shows the plan. For each item it lists the target (`global: default`,
`global: work`, `project`) and each change, such as
`add to ~/.claude/CLAUDE.md: plan-first` or
`register MCP server firecrawl with $FIRECRAWL_API_KEY`. Platform skips are shown
before the plan, even when there is nothing to install. Under the plan the CLI lists
items Codex or oh-my-pi do not get.

Check the requirements and review the plan. Return to the catalog to revise
selections, or confirm to install. If an operation fails, dependent operations
are blocked for the affected targets. Other operations continue. The summary
groups results by scope. **Retry failed** keeps completed operations and the
original backups. **Show details** lists per-agent skips, diagnostics and full
recovery paths. F1 opens the session log. Unattended output includes details. If you press Ctrl+C, files already written
stay complete and the remaining items are skipped. The `.bak-setup-ai` copies stay until
every item succeeded; a run that fails or is interrupted leaves them for recovery.

## Run it without prompts

Each question has a flag, except the one about a missing MCP key. For Firecrawl,
`SETUP_AI_FIRECRAWL_REF` answers it. With `--yes`, or when output is not a terminal, the
CLI never prompts.

| Flag                                                              | Effect                                                                                                         |
| ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `--agents <ids>`                                                  | `claude`, `codex`, `omp`, comma-separated. Defaults to detected agents.                                        |
| `--scope <scope>`                                                 | `project` or `global-and-project` (default).                                                                   |
| `--global-items <ids>`                                            | Replace the global selection. Use `''` for none.                                                               |
| `--project-items <ids>`                                           | Replace the project selection. Use `''` for none (global-only setup).                                          |
| `--only <categories>`                                             | Derive defaults from these comma-separated categories.                                                         |
| `--rules <ids>`                                                   | Narrow grouped rules, for example `comments,plan-first`. Use `''` for none.                                    |
| `--global <categories>`                                           | Derive global defaults from these categories. `--global ''` does not disable global-only items.                |
| `--instances <names>`                                             | Filter global config dirs, for example `default,work`.                                                         |
| `--interview [topics]`                                            | Ask again in an interactive install: `personal`, `evals`, `language`, `1password`, `models`; all when omitted. |
| `--model <alias>`, `--subagent-model <alias>`, `--effort <level>` | Set the models and effort of the Claude Code settings.                                                         |
| `--collegium-codex on\|off`, `--collegium-omp on\|off`            | Choose delegation per backend for the selected Collegium plugin.                                               |
| `--embedding <model>`                                             | Set the global `zg` model. Quiet mode otherwise recommends a multilingual model.                               |
| `--dry-run`                                                       | Show the plan without writing.                                                                                 |
| `--yes`                                                           | Run without prompts.                                                                                           |

Use `--help` for item IDs. For example, `--yes --agents codex --scope project
--project-items tests` installs only the project testing instructions. One item ID
cannot go in both exact lists. Without exact lists, non-opt-in categories and their
recommended placements supply the defaults.

The CLI refuses project items in your home directory, where `./.claude` is your global
config and their hook paths would break in every other project. Run it from a project,
or, in the default scope without `--project-items`, send those categories global with
`--global`; the error names them.

Category ids: `engineering-rules`, `engineering-plugins`, `process-flow`,
`context-saving`, `tool-call-hygiene`, `code-search`, `mcp-servers`, `skills`,
`security-hooks`, `conveniences`, `output-style`, `event-logger`, `claude-settings`.

Grouping does not change category IDs or scope. For example, `--only process-flow --rules
plan-first` installs the plan-first rule without Plannotator or engineering rules. Rules
from disabled categories do not enable them, and `--rules` does not filter other items,
except the test-writing plugin, which installs with Tests.

## Keep your choices in a profile

Pass `--config profile.json` to reuse your choices and add your own MCP servers,
skills and plugins. Flags override profile fields individually. Use `agents`, `scope`,
`globalItems` and `projectItems` for exact choices. Use `only`, `rules` and `global`
to change the defaults for an omitted list; an empty exact list selects none.
To use `--scope project` with a profile that selects `globalItems`, also pass
`--global-items ''`.

```json
{
  "agents": ["claude", "codex"],
  "scope": "global-and-project",
  "globalItems": ["context7", "comments", "mcp-my-server", "skill-my-skill"],
  "projectItems": ["tests", "plan-first"],
  "instances": ["default", "work", "codex"],
  "mcpServers": [
    {
      "name": "my-server",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": { "env": "MY_SERVER_KEY", "prefix": "Bearer " } }
    }
  ],
  "skills": [{ "source": "owner/repo", "name": "my-skill" }],
  "plugins": [
    { "plugin": "my-plugin", "marketplace": { "name": "my-market", "source": "owner/repo" } }
  ]
}
```

Personal items default to global installation. A project may explicitly opt into a profile skill with `--project-items skill-my-skill`. Use `--project-items mcp-my-server` for a profile MCP server. Personal plugins stay global. Each goes to every selected
agent that supports its kind; add `"agents": ["claude"]` to an entry to limit it.
Plugins go to Claude Code and oh-my-pi, never
Codex. The profile never holds a key: global Claude registration takes header values from the
named environment variables at install time, and the other targets read the variables when
the agent starts, so keep them set there.

## Develop

```sh
pnpm install
pnpm dev                   # runs src/cli.ts directly
pnpm check                 # typecheck, lint and tests
pnpm build                 # bundles dist/cli.mjs
```

`EVAL_TOKEN=<token> pnpm eval:testing-rules` measures whether the testing rules change how
Claude Code writes tests; see [`evals/testing-rules`](evals/testing-rules/README.md).

Releases come from [release-please](https://github.com/googleapis/release-please): merging
its release PR tags the version and publishes it to npm.

## License

setup-ai is [MIT](LICENSE), except the attention-kind output style.
[`payload/output-styles/attention-kind.md`](payload/output-styles/attention-kind.md) is a modified
copy of attention-kind from [attention-span](https://github.com/alexgreensh/attention-span) 0.14 by
Alex Greenshpun, and stays under [AGPL-3.0](payload/output-styles/LICENSE.attention-kind).
The published bundle includes [tui](https://github.com/vercel-labs/tui) by Vercel Labs under
Apache-2.0; its license ships as `dist/LICENSE.tui`.

## Testing the wizard locally

For a simulated global Claude registration with one failed attempt, run
`bash scripts/test-omp.sh --fixtures --firecrawl-id abcdefghijklmnopqrstuvwxyz --agents claude --global-items firecrawl,claude-no-web-fetch --project-items ''`.
The isolated shell passes only the selected reference. Shell functions and
login profiles are unavailable. The fake `opp` supplies synthetic credentials.

Run `bash scripts/test-omp.sh --fixtures` for offline CLI stand-ins with a
controlled PATH. Omit `--fixtures` to use real tools. Both modes create a fresh
home, project and temporary directory. They provide environment isolation only.
Real tools can access the network, use system resources and download Chromium.
The terminal transcript in `session.log` can contain your answers. Use synthetic
data and inspect the file before sharing it.
