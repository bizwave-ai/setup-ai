---
description: 'Read before you write or change source code, for readability, naming, code splitting, objects, patterns and types.'
paths:
  - '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,vue,astro}'
  - '**/*.{php,py,go,rs,sh,bash,zsh}'
globs:
  - '**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,vue,astro}'
  - '**/*.{php,py,go,rs,sh,bash,zsh}'
---

# Engineering rules

Write code that already reads this way; apply to **every** file in a change, not
just the first. Patterns are refactoring targets, not upfront mandates — write the
simple version, then reach for a pattern when you feel the friction it removes.

## Readability

- **Blank line between logical blocks**, but keep lines that form one thought packed together — grouping, not double-spacing.
- **Public entry point first, each private helper below its caller, in call order (stepdown).**
- **Decompose into small methods, one task each, at a single level of abstraction** — if a method needs a paragraph to explain, it does too much.
- **Guard clauses over deep nesting** — handle edge cases up top and return early; the main path reads unindented.
- **Name a complex expression with a local** — the name is the explanation.
- **No magic literals — name them.**

## Naming

- **Name after intent, not mechanism** — if a very different implementation would want a different name, generalize it.
- **Name by role, not type** — `employees`, not `employeeList`; `query`, not `queryString`.
- **Separate queries from commands** — a query returns without mutating (`is`/`has`/`can` for booleans);
  a command mutates and returns only what the caller actually uses.

## Code splitting

- **Match the module's style:** OOP → private methods, functional → functions; a class only for state/lifecycle/interface.
  Exception: a shared helper, or a domain algorithm whose edge cases the public methods can't feed cheaply → extract to `helpers/`/`utils/` and test it through its export; never a loose function in the class file.
- **No standalone exported functions in a class file; no grab-bag of unrelated functions** — group by responsibility.
- **No re-export-only `index.*`; import from the real module.** Exception: a real package entry point, a barrel that narrows a large surface, or when the user asks.

## Objects & state

- **Construct fully-formed objects** — all required params upfront, defaults in the constructor; never a half-initialized object for callers to finish.
- **Lazy-init the expensive-and-maybe-unneeded** — defer to first access and cache.
- **Never return a raw mutable collection** — return a copy, an immutable view, or domain-specific add/remove methods.
- **Get the public interface right before the representation** — keep the data layout hidden so it can change without touching callers.

## Patterns — reach for these under friction, not upfront

- **Composition over inheritance** — delegate to a collaborator instead of subclassing; both sides stay independently replaceable.
- **Replace a repeated `if`/`switch` or subclass-per-variant sprawl with polymorphism or a strategy** — a new case becomes a new object, not an edit to existing code.
- **Extract an overgrown method that shares many temporaries into its own object** — temporaries become fields, the body becomes `compute()`, then split it into small methods.
- **Bracket paired actions behind one callback-taking function** (open/close, lock/unlock).

## Simplicity & types

- **Collapse duplication** — two near-identical functions → one with a parameter; `if/else` ladder → lookup; hand-loop → `map`/`filter`. But not if it forces a 2-job boolean flag or merges things likely to diverge.
- **No cast when the static type already satisfies the target** (especially in tests); re-check current/regenerated types before assuming one is needed.
  Exception: real boundaries — in TypeScript `as const`, narrowing `unknown`/`any` from `JSON.parse`/external API, a deliberate `as unknown as T` double.
