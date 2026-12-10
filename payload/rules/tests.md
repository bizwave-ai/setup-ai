---
description: 'Read before you plan, write or change a test, for its level, test doubles, scenarios, name, layout, data and assertions.'
paths:
  - '**/*.{test,spec}.*'
  - '**/__tests__/**'
  - '**/*_test.{go,py}'
  - '**/test_*.py'
  - '**/*.feature'
globs:
  - '**/*.{test,spec}.*'
  - '**/__tests__/**'
  - '**/*_test.{go,py}'
  - '**/test_*.py'
  - '**/*.feature'
---

# Tests

A test gets read when it fails, by someone who did not write it. They should see the
scenario, the action and the expected result without opening another file. The level,
doubles and scenario rules follow Khorikov's *Unit Testing: Principles, Practices, and
Patterns* and Smart's *BDD in Action*.

## What a test must earn

- **Keep a test only if it catches regressions, survives a refactoring that keeps
  behaviour, runs fast and reads easily.** One that fails any of these gets deleted or
  rewritten; never give up resistance to refactoring.
- **Each test fails on a bug a user or caller would notice.**
- **Write tests black-box, from the behaviour.** Use coverage only to find untested code,
  never as a target.

## Choosing the test level

Classify the production code first:

| Code | Tests |
|---|---|
| Domain logic and algorithms: complex, few collaborators | Black-box unit tests through the module's public entry point: every rule, edge case and counterexample |
| Input to output: CLI, parser, generator, API response | Golden tests of the whole output; a controller's response is checked this way inside its integration tests |
| Controllers and orchestration: simple, many collaborators | A few integration tests: the longest happy path, plus edge cases unit tests cannot reach |
| Trivial code: getters, mapping, glue | None |
| Overcomplicated: logic tangled with I/O | None as it stands; propose a Humble Object split (logic out, a thin controller left), then test each part by its row |

- An edge case that fails fast, before any side effect, needs no integration test.
- Test a precondition only when it means something in the domain.
- An integration test goes through every layer that touches the database and checks its
  state independently of the input it sent.
- UI and end-to-end tests cover only a few user journeys; logic that does not depend on the
  UI is tested below it.

## Dependencies and test doubles

- **In-process collaborators stay real**, other domain classes included, even when not built
  yet. A unit is a unit of behaviour, not a class: tests are isolated from each other, not
  classes from each other.
- **Managed dependencies** (only this application reaches them, such as its database): a
  real instance of the production engine, never SQLite or H2 in its place, and assert the
  final state. If it cannot run in tests, write no integration tests and unit-test the
  domain instead.
- **Unmanaged dependencies** (other systems observe them: email, message bus, third-party
  APIs): mock them. One mock per unmanaged dependency, only in integration tests of
  controllers, never in unit tests.
- **Mock at the edge**, on the last type you own before the external system, preferably
  with a hand-written spy. Verify the expected calls and the absence of unexpected ones.
- **Mock only types you own**: wrap a third-party client in your own adapter and mock the
  adapter.
- **Stubs feed data in; never assert calls made to a stub.**
- An interface with a single implementation for an in-process class is a red flag: it exists
  only to mock it. Needing to mock part of a concrete class means the class should be split.
- Test private methods only through the public behaviour that uses them; one too complex for
  that is a missing class. No test-only switches, exposed private state or test hooks in
  production code. Inject time as a value or dependency.
- Database tests clean up data at the start of each test and give setup, action and
  assertions their own transaction. Test repositories only through integration tests; test
  writes thoroughly and reads only when complex or important.

## Writing a test

- **Follow the repo first:** read two or three neighbouring tests and use their framework,
  location and helpers.
- **Name the behaviour, not the mechanism.** The title states what the unit guarantees, as a
  plain fact in domain terms: `rejects an expired token` ✅, `calls validate() and returns
  false` ❌, `should reject…` ❌.
- **One behaviour per test, laid out as setup, action, assertions.** Blank lines separate
  the phases; no phase comments. Several actions or assertion groups, or an `if`, mean
  several behaviours: split the test. An action longer than one line points to an API that
  leaks internals. Several actions are acceptable only against an out-of-process dependency
  that is hard to bring into a state.
- **The test keeps its scenario; helpers keep the plumbing.** Scenario data and assertions
  stay in the test. Building and sending requests, wiring the unit under test or booting
  infrastructure moves to a shared helper once a second test file needs it.
- **Build test data with factory functions that take overrides**, so each test spells out
  only the fields that matter to it. No state built in a shared constructor or `setUp`.
- **Assert the contract the caller relies on**: the returned value, the persisted state, an
  event or log code a consumer keys off. Prefer output over state over interactions. Never
  message wording, error text or internal calls the result already proves.
- **Expected values are literals worked out by hand, or a golden file reviewed line by
  line**; recomputing them with production code makes a tautology.
- **Parameterize only when every row is self-evident**; give complex cases their own tests.
- **No casts or `any` when the types already fit.** A cast hides the mismatch the test
  should catch.
- **Never test a state the domain can't produce**, such as an input every caller already
  rules out.

## Scenarios and rule coverage

- Before testing a feature, list its business rules and, for each rule, examples and
  counterexamples (Example Mapping). A rule without an example is a gap. Ask open
  questions; never guess the answer.
- Write `.feature` files only where the repo already runs a Gherkin runner; elsewhere the
  same examples become native tests named after the rule.
- A good scenario:
  - illustrates one business rule, grouped under `Rule:` where the runner supports it,
    simple cases first;
  - is declarative: what the actor achieves, in domain language, not clicks, fields or
    URLs;
  - has a named persona, not "I" or "the user";
  - shows only the data that changes the outcome;
  - puts every precondition it needs, and nothing else, in `Given`, the one action in
    `When`, the outcome in `Then`, with no checks mid-flow and no cleanup steps;
  - sets up its own data and runs alone;
  - has a title that says what is special about the example and leaves the outcome out.
- Put variations of one rule in a `Scenario Outline` with `Examples`, and look for edge
  cases as new rows. When rows belong at different levels, split the Outline.
- Verify each scenario at the level its code needs (table above). Most run as unit or
  integration tests through step definitions; only the few journeys go through the UI.
- Keep step definitions in layers: business rules call business-flow steps, which call
  technical code (page objects, API clients); a step never mixes domain language with
  selectors or URLs.

## When tests go red

- A test that matches its scenario and fails has found a production bug: report it, never
  bend the test until it passes.
- A failing golden test shows changed output: accept the new golden file only when every
  line of its diff is the intended change; any other line is a bug to report.
- A test that departs from its scenario (wiring, setup, wrong double) gets fixed to match
  it.
- A run that fails before any assertion (database down, missing config) is an environment
  problem: fix the environment or report it; never swap in a mock or an in-memory database
  to get green.
- When only writing tests, leave production code alone. If a rule above needs a seam the
  code lacks (own adapter, injected time, a split class), propose that change instead of
  working around it.
- Adding or upgrading a dependency, test-only ones included (Testcontainers, a test
  database driver), is a change to ask about first, not part of writing tests.
