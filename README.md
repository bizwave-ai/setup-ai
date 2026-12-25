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

You need Node 22.18 or newer and pnpm 10.4 or newer. Installing zvec-grep relies on
`pnpm add --allow-build`, which pnpm 10.4 introduced.

```sh
pnpm dlx @bizwave/setup-ai
```

Run it from the project you want to set up.

## What it asks

### Agents, scope and items

Choose Claude Code, Codex or oh-my-pi, then choose **This project only** or
**Global settings and this project**. Mixed scope lets you refine the Claude global
config dirs when several are available, then pick global items and project items
separately. Either list can be empty. An item checked globally is not offered again
for this project; previously installed files are left alone.

Project-only setup writes only inside the project. Claude plugins are declared in
`.claude/settings.json`; Claude handles activation after workspace trust. Other
project hooks, plugins and styles are Claude-only.

Claude-only projects keep instructions in `.claude/CLAUDE.md`. With Codex or
oh-my-pi, shared instructions go into `AGENTS.md` and root `CLAUDE.md` imports them.
Setup keeps existing imports and direct symlinks between those files. If either root
path cannot be used, project-only setup stops before writing. Mixed setup skips the
shared instructions and continues with the remaining items.

Scoped rules go to `.agents/rules/`, with an index in `AGENTS.md`. Claude also gets
native `.claude/rules/` copies when selected, except the Tests rule when the
test-writing plugin goes into the project in the same run.

| Category                | You get                                                                                                               | Keep in mind                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Engineering & planning  | Engineering rules, AI docs (`.ai/`), AI SDLC, plan-first, Plannotator, `wt`, `wt-clean` and the wt rule               | AI SDLC and Plannotator are Claude Code only, and AI SDLC installs only with Engineering plugins. AI docs is project only (a global run adds it to the project only when `--rules` names it) and sets `plansDirectory` in `.claude/settings.json`. Codex and oh-my-pi get global instructions in `AGENTS.md` and scoped rules in `~/.agents/rules`. Codex reads those rules via its `AGENTS.md` index. |
| Context & tool use      | Context-saving and after-compaction rules, fast-jev-compaction, and tool-call hygiene                                 | Claude Code only. Tool-call hygiene can go into a project (global recommended); the other choices are global only.                                                                                                                                                                                                                                                                                     |
| Engineering plugins     | fd3, code-review, dev-kit, pr-proof, tester, test-writing, code-story and anti-slop from `grixu/cc-toolkit`           | Claude Code only. test-writing gives Claude the detailed testing rules, so Claude skips the Tests rule file when both go to the same scope; Codex and oh-my-pi still get it.                                                                                                                                                                                                                           |
| Code search (zvec-grep) | The `zg` CLI and the code-index plugin                                                                                | Index each repo later with `/code-index:setup`. Setup asks about the model only when installing `zg` globally.                                                                                                                                                                                                                                                                                         |
| MCP servers             | context7, and firecrawl with a rule to search the web with it                                                         | Set `$FIRECRAWL_API_KEY` before you run the CLI, or firecrawl fails to install. context7 works without `$CONTEXT7_API_KEY`, at a lower rate limit.                                                                                                                                                                                                                                                     |
| Skills                  | writing-for-agents, retro, teach, wait-what, humanizer, agent-browser, fireworks-tech-graph and three Obsidian skills | Always global, for every agent. Sets up the Agent Browser CLI and Chromium; on Linux, missing system libraries may require sudo.                                                                                                                                                                                                                                                                       |
| Security hooks          | Hooks that block dangerous commands and protect secrets, and a 1Password rule                                         | The hooks run before every Bash, Read, Edit and Write. Codex runs them only after you trust them in `/hooks`.                                                                                                                                                                                                                                                                                          |
| Conveniences            | stop-sound (macOS only) and a status line                                                                             | The status line is global only.                                                                                                                                                                                                                                                                                                                                                                        |
| Output style            | The attention-kind output style                                                                                       | Recommended global, global only, Claude Code only. Sets `outputStyle` in your user `settings.json`; restart Claude Code to see it. A style you picked earlier with `/output-style` or `/config` in a project still wins there; run `/output-style Attention-kind` in that project to switch.                                                                                                           |
| Event logger            | A hook event logger                                                                                                   | Recommended global. It records every hook event; leave it out unless you debug hooks.                                                                                                                                                                                                                                                                                                                  |
| Claude Code settings    | Models and effort, subagent limits, compaction, WebFetch off, no attribution, transcript retention                    | Recommended global, global only, Claude Code only. Each item sets its keys over your own values in `settings.json`.                                                                                                                                                                                                                                                                                    |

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

The global picker offers your existing `personal.md`, kept beside the profile or in
`~/.config/setup-ai/`. Uncheck it to leave it out. If the file is missing, check the
personal section to start an interview after confirming installation. The interview
needs a signed-in `claude` CLI and does not run in quiet mode or on a dry run.
Use `--interview` to rewrite an existing section in an interactive install.

### Rules that ask about you

Four rules ask questions after you pick items, each only when the rule is planned
globally and its answers are not saved yet:

- **Running evals** (`evals.md`): Claude interviews you about where evals run, which
  credentials they use (separate accounts, OAuth or API tokens, a 1Password item ID) and
  the usage caps to respect, then writes the rules for you to review. The interview
  needs a signed-in `claude` CLI.
- **Language** (`languages.json`): list the languages you work in, separated by commas
  (`Polish, English`, `polski`, `pl`), then pick one for the conversation, commits, PRs,
  code, docs and generated pages.
- **1Password** (`1password.json`): your accounts, and service-account tokens for agents.
  For each token you name a command, such as `opa`, and the CLI writes it to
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
installs. A project install keeps the default text, since the team shares that `CLAUDE.md`. Saved answers are reused without asking. Keep the files with your
profile, and a new machine skips the questions.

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

Confirm to install. Items install one at a time. If one fails, the rest still install,
and the CLI lists the failures at the end. If you press Ctrl+C, files already written
stay complete and the remaining items are skipped. The `.bak-setup-ai` copies stay until
every item succeeded; a run that fails or is interrupted leaves them for recovery.

## Run it without prompts

Each question has a flag. With `--yes`, or when output is not a terminal, the CLI never
prompts.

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
from disabled categories do not enable them, and `--rules` does not filter other items.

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

Your own items are eligible only for global installation. Each goes to every selected
agent that supports its kind; add `"agents": ["claude"]` to an entry to limit it.
Plugins go to Claude Code and oh-my-pi, never
Codex. Header values come from the named environment variables at install time, so the
profile never holds a key.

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
