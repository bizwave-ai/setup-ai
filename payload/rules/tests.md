---
description: 'Read before you write or change a test, for its name, layout, helpers, test data and assertions.'
paths:
  - '**/*.{test,spec}.*'
  - '**/__tests__/**'
  - '**/*_test.{go,py}'
  - '**/test_*.py'
globs:
  - '**/*.{test,spec}.*'
  - '**/__tests__/**'
  - '**/*_test.{go,py}'
  - '**/test_*.py'
---

# Tests

A test gets read when it fails, by someone who did not write it. They should see the
scenario, the action and the expected result without opening another file.

- **Name the behaviour, not the mechanism.** The title states what the unit guarantees, in
  domain terms: `rejects an expired token` ✅, `calls validate() and returns false` ❌.
- **One behaviour per test, laid out as setup, action, assertions.** Blank lines separate
  the phases; no phase comments.
- **The test keeps its scenario; helpers keep the plumbing.** Scenario data and assertions
  stay in the test. Building and sending requests, wiring the unit under test or booting
  infrastructure moves to a shared helper once a second test file needs it.
- **Build test data with factory functions that take overrides**, so each test spells out
  only the fields that matter to it.
- **Assert the contract the caller relies on**: the returned value, the persisted state, an
  event or log code a consumer keys off. Never message wording, error text or internal calls
  the result already proves.
- **No casts or `any` when the types already fit.** A cast hides the mismatch the test
  should catch.
- **Never test a state the domain can't produce**, such as an input every caller already
  rules out.
