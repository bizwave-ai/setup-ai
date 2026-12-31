## Tool-call hygiene

- Prefer explicit working directories and absolute paths. Use the agent's background task notifications when available.
- When a security hook blocks a tool call, correct the command before retrying. Check which steps still need to run.
- In zsh, a `$VAR` holding a command and its arguments runs as one word: write the command inline. Never name a variable `path` (in zsh it is `$PATH`). An unmatched glob aborts the whole command: quote it or check with `ls -d` first.
- Secrets: never run `env`/`printenv` or print credential files (`.env`, SSH keys, cloud CLI credentials). Check a variable as `test -n "$VAR" && echo set || echo unset` — the name appears only in the test — or a file with `test -f path`; or ask.
- 1Password: `op read`/`item get`/`document get` only as `VAR=$(op … 2>/dev/null)`, then use `$VAR`; or `op run` without `--no-masking`. No pipe or other redirection in or after it: zsh's MULTIOS sends `2>&1 >/dev/null | head` to the pipe too. Metadata via `op item get … --format json | jq '.fields[] | {label, type}'` (fields) or `| jq '{title, category, vault: .vault.name}'` (the item itself) is allowed, one form per command.
- Secret stores: `gcloud secrets versions access`, `kubectl get secret -o …`, `aws secretsmanager get-secret-value`, `vault kv get`/`vault read` only as `VAR=$(… 2>/dev/null)`, optionally `| jq -r '.KEY'` inside the `$(…)`. Probe auth with a non-secret call (`gcloud secrets list`), never with the read itself.
- Git: never bypass hooks (`--no-verify`, `HUSKY=0`, `core.hooksPath`); fix what the hook flags. If lint-staged's stash would clobber unstaged hunks you're splitting, ask first.
