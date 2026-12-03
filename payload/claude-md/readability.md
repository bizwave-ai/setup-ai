## Readability

Code is read far more often than it is written, so write it to be read, tests included:

- Small functions with one task each, public entry point first and helpers below in call
  order; guard clauses over nesting; blank lines between logical blocks.
- Names say intent and role, not mechanism or type; name complex expressions and magic
  literals.
- A test's name states the behaviour it guards; its body shows setup, action and
  assertions, with plumbing in helpers and data from factories.
