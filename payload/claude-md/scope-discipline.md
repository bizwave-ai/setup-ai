## Scope discipline

- Don't add unrequested scripts, guards, locks, or subagent definitions to the codebase
  or config
- Don't bump versions (packages, charts, API versions) unless explicitly asked
- Before writing a utility/primitive, check for an existing library or in-repo
  helper and use it (e.g. uuid v5 over a hand-rolled deterministic id)
