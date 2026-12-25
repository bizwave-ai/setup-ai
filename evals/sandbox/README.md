# Eval sandbox

`run.sh` runs one headless agent session (Claude Code, Codex or oh-my-pi) on a clean slate, so
an eval measures only what the run was given. Evals call it once per run:

```sh
evals/sandbox/run.sh <claude|codex|omp> <run dir> <model>
evals/sandbox/run.sh exec <run dir> <command...>
```

The run dir holds `ws/` (the workspace, its own git repo), `home/` (the agent's `HOME`, with
its config dir and auth already in place) and `prompt.txt`. The script writes `trace.jsonl`,
`stderr.log` and `seconds` beside them. `exec` runs a command in `ws/` with the same `HOME`,
environment and blocked services, for graders that execute what an agent wrote; it needs no
`prompt.txt`, writes no trace and exits 2 when the sandbox refuses to start.

What keeps the operator's setup out:

| Channel                                                                                                  | How it is closed                                                                                           |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Instruction files of ancestor folders (`CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`) | refuses to start when one sits above the workspace; keep runs under `$TMPDIR`                              |
| User config, memory, plugins, skills, MCP servers                                                        | the agent's config dir lives in the run's own `HOME`, which holds only what the eval put there             |
| Claude Code auto memory                                                                                  | `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`                                                                        |
| Session variables of the agent that starts the eval                                                      | `env -i`, then only `HOME`, `USER`, `PATH`, `TMPDIR`, `LANG`, `SHELL` and the agent's own                  |
| The host's Docker                                                                                        | failing `docker`/`podman`/OrbStack shims, a dead `DOCKER_HOST`, an empty `DOCKER_CONFIG`                   |
| The host's PostgreSQL                                                                                    | macOS `sandbox-exec` blocks its binaries and port 5432; elsewhere it refuses to start when it finds either |
| Reads by absolute path (`cat /Users/you/.claude/CLAUDE.md`)                                              | the trace is scanned for the operator's dot dirs, which `PATH` leaves out; a hit exits 3                   |

Treat a run with `leak.log` as void. A run that names the container engine's socket path
directly still reaches it.

Per harness:

- **claude:** `CLAUDE_CONFIG_DIR=home/.claude`, token in `EVAL_TOKEN`, stream-json trace with
  cost.
- **codex:** `CODEX_HOME=home/.codex` with a copied `auth.json`, `--ephemeral --json`, the last
  message in `last.md`. Copying a ChatGPT login is fine for a batch; if Codex refreshes it in a
  run, the copy in your `~/.codex` may need `codex login` again.
- **omp:** `PI_CODING_AGENT_DIR=home/.omp/agent` with copied `agent.db` (auth) and `models.db`,
  `--auto-approve --mode json --no-session`.

Needs GNU `timeout` (`brew install coreutils` on macOS). `EVAL_TIMEOUT` caps a run (default 1200 s); `EVAL_OPERATOR_HOME` sets the home the leak scan
looks for (default `$HOME`).
