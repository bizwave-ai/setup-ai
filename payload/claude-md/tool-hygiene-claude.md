### Claude Code only

- Bash: never start with `cd` — use absolute paths or a dir flag (`pnpm -C docs/site build`). Never `sleep`-poll; end the turn and let the background task/Monitor notify you.
- `rm`: write every path literally and absolutely — a variable, glob or `$(…)` in an `rm` path triggers Claude Code's critical-path check, which prompts even in bypassPermissions mode and denies after 2 min unanswered.
- Files: `Read` a known file, not `cat`; change files with `Edit`/`Write`, not heredocs, redirection, `sed`/`perl`/`python`.
