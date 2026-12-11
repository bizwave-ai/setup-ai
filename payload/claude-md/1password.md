## 1Password

- NEVER print anything from 1Password to output — no field value, no notes
  (`notesPlain`), no bare `op item get`; notes often hold plaintext tokens, so every
  field is a secret
- Pass values straight into the consuming command: `T=$(op read 'op://…')`, then use
  `$T`; or `op run`. Discover items by title and field metadata only
  (`jq '.fields[] | {label, type}'` or `jq '{title, category, vault: .vault.name}'`)
