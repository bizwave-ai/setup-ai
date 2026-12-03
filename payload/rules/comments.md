---
description: 'Read before you write or change a code comment, to know when one earns its place and what to leave out.'
paths:
  - '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,vue,astro}'
  - '**/*.{php,py,go,rs,sh,bash,zsh,sql,css,scss}'
  - '**/*.{tf,hcl,yml,yaml,toml}'
globs:
  - '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,vue,astro}'
  - '**/*.{php,py,go,rs,sh,bash,zsh,sql,css,scss}'
  - '**/*.{tf,hcl,yml,yaml,toml}'
---

# Comments

Code should read without narration, so add a comment only when it carries a *why* the
code cannot show: a constraint, trade-off, gotcha or ordering rule. When unsure, leave it out.

`// sequential — the upstream rate-limits per source IP`  ✅
`// loop over users and add up their counts`  ❌ (the code already says this)

A good comment:
- **Explains a decision, not mechanics.** Give the reason behind a constraint, an odd
  value or a workaround. Skip obvious code and textbook patterns.
- **Stays short.** One load-bearing sentence, never longer than the code it annotates.
- **Stands alone.** Inline the fact instead of pointing to another file, an internal doc
  or a spec or ticket slot (`see handler.ts`, `per DD_PLAN §4.1`, `F1:`, `spec §7`,
  `ADR §2.1`). Stable external pins are fine: an RFC or CVE number, a URL pinned to a version.
- **Lives where the behavior lives.** Put the rationale on the code that performs the
  behavior, not on a distant declaration. A note about a value's own meaning
  (`// 0 means unbounded, not disabled`) stays on the value.

Leave out:
- **Narration**, at any level of abstraction, including domain-flavored restatements and
  descriptions of how a value is built (`// take the first 10, sorted by date`).
- **Change history** (`previously…`, `was X, now Y`, `fixed in PROJ-123`), which lives in
  git. A still-live constraint that cites a ticket is fine.
- **Banners and section dividers** (`// ===== PERFORMANCE =====`).
- **Test phase markers** (`// GIVEN`, `// WHEN`, `// THEN`, `// Arrange`, `// Act`,
  `// Assert`), even when neighbouring tests use them. Blank lines separate the phases.
- **Commented-out code.** Git keeps it.

Keep a comment despite the above in two cases, tightened to the load-bearing point: a
complex algorithm (non-trivial math, a tricky state machine, bit-twiddling) needs a brief
*what*, or a process comment is critical to correctness or security, or truly intricate.
