## Git worktrees

Create every new Git worktree with `wt <name> [branch-name]`, including tasks that would otherwise use `git worktree add`, `EnterWorktree`, or Agent `isolation: "worktree"`. It copies available local files and reuses or rebuilds the index when it can. Use `WT_INSTALL=1 wt <name> [branch-name]` to install dependencies when the worktree has a `package.json` and you trust the branch.

New branches start from the default branch on `origin`. To use another base, run `WT_BASE=origin/develop wt <name> [branch-name]` with the remote and branch you want.

If the managed command is not first on `PATH`, use `"$HOME/.local/bin/wt"` with the same arguments. If it is absent on macOS or Linux, run setup to install it. On other platforms, report that `wt` is unavailable. Do not fall back to a native worktree creator.
