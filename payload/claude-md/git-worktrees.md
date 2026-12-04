## Git worktrees

Create every new Git worktree with `wt <name> [branch-name]`, including tasks that would otherwise use `git worktree add`, `EnterWorktree`, or Agent `isolation: "worktree"`. It seeds local files and the index and installs dependencies when the worktree has a `package.json`.

If the managed command is not first on `PATH`, use `"$HOME/.local/bin/wt"` with the same arguments. If it is absent, run setup to install it rather than using a native worktree creator.
