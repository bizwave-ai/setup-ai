## Tool-call hygiene

Lines marked [hook] are enforced where the security hooks are installed: a blocked command never passes on retry, so rewrite it
instead of re-sending it. A block drops the whole command, so re-run its other steps.

- Bash: never start with `cd` — use absolute paths or a dir flag (`pnpm -C docs/site build`). Never `sleep`-poll; end the turn and let the background task/Monitor notify you.
- A `$VAR` holding a command and its arguments runs as one word in zsh: write the command inline. Never name a variable `path` (in zsh it is `$PATH`). An unmatched glob aborts the whole command: quote it or check with `ls -d` first.
- `rm`: write every path literally and absolutely — a variable, glob or `$(…)` in an `rm` path triggers Claude Code's critical-path check, which prompts even in bypassPermissions mode and denies after 2 min unanswered.
- Files: `Read` a known file, not `cat`; change files with `Edit`/`Write`, not heredocs, redirection, `sed`/`perl`/`python`.
- Secrets [hook]: never run `env`/`printenv` or print credential files (`.env`, SSH keys, cloud CLI credentials). Check a variable as `test -n "$VAR" && echo set || echo unset` — the name appears only in the test — or a file with `test -f path`; or ask.
- 1Password [hook]: `op read`/`item get`/`document get` only as `VAR=$(op … 2>/dev/null)`, then use `$VAR`; or `op run` without `--no-masking`. No pipe or other redirection in or after it: zsh's MULTIOS sends `2>&1 >/dev/null | head` to the pipe too. Metadata via `op item get … --format json | jq '.fields[] | {label, type}'` (fields) or `| jq '{title, category, vault: .vault.name}'` (the item itself) is allowed, one form per command.
- Secret stores [hook]: `gcloud secrets versions access`, `kubectl get secret -o …`, `aws secretsmanager get-secret-value`, `vault kv get`/`vault read` only as `VAR=$(… 2>/dev/null)`, optionally `| jq -r '.KEY'` inside the `$(…)`. Probe auth with a non-secret call (`gcloud secrets list`), never with the read itself.
- Git: never bypass hooks (`--no-verify`, `HUSKY=0`, `core.hooksPath`); fix what the hook flags. If lint-staged's stash would clobber unstaged hunks you're splitting, ask first.
