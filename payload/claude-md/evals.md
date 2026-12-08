## Running evals

- Run evals (skill evals, benchmark loops, batches of `claude -p` or `codex exec`) on an
  account or API key set aside for them, so the current session keeps its usage limits;
  ask which one when none is named
- Hand that credential to the eval process alone: `T=$(op read 'op://…' 2>/dev/null)`,
  then `CLAUDE_CODE_OAUTH_TOKEN="$T" claude -p …`
- Check its usage before a batch and between batches; when it reaches a limit, stop and
  report when the limit resets
