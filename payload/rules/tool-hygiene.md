# Tool-call hygiene (hooks block these — don't burn a call finding out)

- Bash: never start with `cd` — use absolute paths or a dir flag (`pnpm -C docs/site build`). Never `sleep`-poll; end the turn and let the background task/Monitor notify you.
- `rm`: write every path literally and absolutely — a variable, glob or `$(…)` in an `rm` path triggers Claude Code's critical-path check, which prompts even in bypassPermissions mode and denies after 2 min unanswered.
- Files: `Read` a known file, not `cat`; change files with `Edit`/`Write`, not heredocs, redirection, `sed`/`perl`/`python`.
- Code search: `codebase-memory-mcp` `search_graph`/`search_code` before any grep (`cbm-bash-search-gate`); pass `project` on every call — get it once from `list_projects`.
- Secrets: never run `env`/`printenv` or print credential/config files (ADC json, `~/.spacelift/config.json`); test one var or file (`test -n "$VAR"`, `test -f path`) or ask.
- Git: never bypass hooks (`--no-verify`, `HUSKY=0`, `core.hooksPath`); fix what the hook flags. If lint-staged's stash would clobber unstaged hunks you're splitting, ask first.
