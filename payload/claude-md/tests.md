## Tests

A test's name states the behaviour it guards; its body shows setup, action and
assertions, with plumbing in helpers and data from factories.

Decide what to test from the production code before writing a test:

- Domain logic and algorithms get thorough unit tests; controllers a few integration tests
  along the longest happy path; trivial code none; logic tangled with I/O a proposal to
  split it first.
- In-process collaborators stay real. The app's own database runs for real on the
  production engine, never SQLite or an in-memory fake in its place; mock only what other systems
  observe (email, message bus, third-party APIs), at the edge, through an adapter you own.
- Assert what the code produces, never the steps it took; stubs feed data in and are never
  asserted.
- When only writing tests, leave production code and dependencies alone: a test that
  matches the expected behaviour and fails has found a bug to report, not a test to bend.
