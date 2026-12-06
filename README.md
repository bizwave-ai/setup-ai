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

You need Node 22.18 or newer and pnpm.

```sh
pnpm dlx @bizwave/setup-ai
```

Run it from the project you want to set up. Items you do not install globally go to
that project's `.claude/`.

## What it asks

### 1. What to set up

Pick categories. All of them start selected, except Context saving, Tool call hygiene,
Output style and Event logger, which you opt into.

| Category                | You get                                                                                                                                                           | Keep in mind                                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engineering rules       | `CLAUDE.md` sections on how to work, pnpm, checking docs, comments, readability, testing, language, scope and commits, plus path-scoped rules for comments, code and tests | They shape every session. Codex and oh-my-pi get the sections in `AGENTS.md` and the rules in `~/.agents/rules`, which Codex reads only when its `AGENTS.md` points it there. |
| Engineering plugins     | fd3, code-review, dev-kit, pr-proof, tester, code-story and anti-slop from `grixu/cc-toolkit`                                                                     | Claude Code only.                                                                                                                                                             |
| AI process flow         | The Plannotator plugin and a plan-first rule                                                                                                                      | The agent shows a plan for non-trivial work and waits for your approval.                                                                                                      |
| Context saving          | Rules for saving context and for work after compaction, and the fast-jev-compaction plugin                                                                        | Global only, so step 2 does not list it. Claude Code only. The plugin changes how Claude compacts context.                                                                    |
| Tool call hygiene       | A rule for making tool calls                                                                                                                                      | Recommended global. Claude Code only.                                                                                                                                         |
| Code search (zvec-grep) | The `zg` CLI, installed with `pnpm add -g`, and the code-index plugin                                                                                             | Index each repo later with `/code-index:setup`. Choosing this adds step 5.                                                                                                    |
| MCP servers             | context7, firecrawl, and a rule to search the web with firecrawl                                                                                                  | Set `$FIRECRAWL_API_KEY` before you run the CLI, or firecrawl fails to install. context7 works without `$CONTEXT7_API_KEY`, at a lower rate limit.                            |
| Skills                  | writing-for-agents, retro, teach, wait-what, humanizer, agent-browser, fireworks-tech-graph and three Obsidian skills                                             | Always global, for every agent. Sets up the Agent Browser CLI and Chromium; on Linux, missing system libraries may require sudo.                                              |
| Security hooks          | Hooks that block dangerous commands and protect secrets, and a 1Password rule                                                                                     | The hooks run before every Bash, Read, Edit and Write. Codex runs them only after you trust them in `/hooks`.                                                                 |
| Conveniences            | stop-sound (macOS only) and a status line                                                                                                                         | The status line is global only.                                                                                                                                               |
| Output style            | The attention-kind output style                                                                                                                                   | Recommended global. Claude Code only. Installing it copies the file; Claude Code keeps its current style until you select it.                                                 |
| Event logger            | A hook event logger                                                                                                                                               | Recommended global. It records every hook event; leave it out unless you debug hooks.                                                                                         |

### 2. What goes global

The CLI lists the categories where you have a choice. Context saving and Skills are always
global, so they are not listed; of MCP servers, only the web-search rule has a choice. Tool
call hygiene, Output style and Event logger start selected, because they work the same in
every project; the rest starts unselected.

- **Global** items go to `~/.claude` and every other config dir from step 3, and apply
  to all your projects.
- **Project** items go to `./.claude`. You can commit them for your team, but only
  Claude Code reads them; Codex and oh-my-pi get global items only.

An item that supports one scope goes there whatever you pick. The plan marks it with
"the only scope it supports".

### 3. Which config dirs

The CLI asks this when you install something globally and it finds more than one config
dir: `~/.claude` (or `$CLAUDE_CONFIG_DIR`), each `~/.ccs/instances/*`, `~/.codex` and
`~/.omp/agent`. All start selected.

If you leave out a ccs instance, it gets no plugins or MCP servers. Files that instances
share through symlinks still go once to the shared dir. If you leave out `codex` or
`omp`, that agent gets nothing.

### 4. Your personal CLAUDE.md section

If you have no `personal.md` yet, the CLI offers to write one with Claude. Claude asks
a few questions about you and shows the section it wrote. You can save it, ask for
changes, or skip it. The interview needs a signed-in `claude` CLI.

The CLI keeps `personal.md` next to your `--config` profile, or in
`~/.config/setup-ai/` without one. When the file exists, the CLI adds it to your global
`CLAUDE.md` and `AGENTS.md` without asking. Pass `--interview` to write it again. Keep
it with your profile, and a new machine skips the interview.

### 5. Embedding model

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

### 6. Plan and install

The CLI shows the plan. For each item it lists the target (`global: default`,
`global: work`, `project`) and each change, such as
`add to ~/.claude/CLAUDE.md: plan-first` or
`register MCP server firecrawl with $FIRECRAWL_API_KEY`. Under the plan it lists the
items this OS skips and the items Codex or oh-my-pi do not get.

Confirm to install. Items install one at a time. If one fails, the rest still install,
and the CLI lists the failures at the end. If you press Ctrl+C, files already written
stay complete and the remaining items are skipped. The `.bak-setup-ai` copies stay until
every item succeeded; a run that fails or is interrupted leaves them for recovery.

## Run it without prompts

Each question has a flag. With `--yes`, or when output is not a terminal, the CLI never
prompts.

| Flag                    | Replaces                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `--only <categories>`   | Step 1. Comma-separated, for example `engineering-rules,skills`.                      |
| `--global <categories>` | Step 2. `--global ''` opts out of the recommendations; global-only items stay global. |
| `--instances <names>`   | Step 3, for example `default,work`                                                    |
| `--interview`           | Writes step 4 again                                                                   |
| `--embedding <model>`   | Step 5                                                                                |
| `--dry-run`             | Shows the plan and writes nothing                                                     |
| `--yes`                 | Accepts the defaults                                                                  |

The defaults are every category that is not opt-in, the three global recommendations,
every config dir and no interview. A `--yes` run therefore installs every default item
that supports the project scope into the current directory. When you add Tool call
hygiene, Output style or Event logger with `--only`, they go global unless you pass
`--global`. Without `--embedding`, it assumes non-English text when it recommends a
model.

The CLI refuses project items in your home directory, where `./.claude` is your global
config and their hook paths would break in every other project. Run it from a project,
or send those categories global with `--global`; the error names them.

Category ids: `engineering-rules`, `engineering-plugins`, `process-flow`,
`context-saving`, `tool-call-hygiene`, `code-search`, `mcp-servers`, `skills`,
`security-hooks`, `conveniences`, `output-style`, `event-logger`.

## Keep your choices in a profile

Pass `--config profile.json` to reuse your answers and to add your own MCP servers,
skills and plugins. Flags override the profile; `--global ''` is the same as `"global": []`.

```json
{
  "only": ["engineering-rules", "skills", "mcp-servers"],
  "global": ["engineering-rules"],
  "instances": ["default", "work"],
  "embedding": "local/embeddinggemma-300m",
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

Your own items always install globally. Each goes to every agent that supports its kind;
add `"agents": ["claude"]` to limit it. Plugins go to Claude Code and oh-my-pi, never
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
