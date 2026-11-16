# Code exploration (Codebase Memory MCP)

- For structural questions in an indexed repo (callers, callees, definitions,
  dependencies, imports), use the graph before text search: `search_graph`, then
  `trace_path`, then `get_code_snippet`. Use `search_code` or grep for literals, log and
  config strings, non-code files and wide multi-term sweeps.
- Each git worktree is its own CBM project. When `list_projects` shows none for your
  tree, run `index_repository(repo_path=<root>, async=true)`.
- In `search_code`, `file_pattern` matches the basename only, so a path in it silently
  returns 0 hits. Filter folders with `path_filter`.
- If the CBM server is unavailable, say so once and continue with `Read` and native
  search. If the search gate still blocks you, tell me.
