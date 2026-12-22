## Git worktrees

Create every new Git worktree with `wt <name>`, including tasks that would otherwise use `git worktree add`, `EnterWorktree`, or Agent `isolation: "worktree"`. It copies `CLAUDE.local.md`, `.claude/settings.local.json` and `.zgignore` from the main checkout, no other ignored files such as `.env`, and the zvec-grep index from the current worktree, or from the main checkout when it has none, and rebuilds the index when it can if neither has one. Use `WT_INSTALL=1 wt <name>` to install dependencies when the worktree has a `package.json` and you trust the branch.

New branches start from the default branch on `origin`. To cut from another ref, pass `--base origin/develop` (a remote branch, fetched first) or a local branch, tag or SHA. To check out a branch other than `feat/<name>`, pass `--branch <branch>`.

If the managed command is not first on `PATH`, use `"$HOME/.local/bin/wt"` with the same arguments. If it is absent on macOS or Linux, run setup to install it. On other platforms, report that `wt` is unavailable. Do not fall back to a native worktree creator.
