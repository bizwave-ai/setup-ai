# Testing rules eval

Checks whether the testing part of the Engineering rules (`payload/claude-md/tests.md` and
`payload/rules/tests.md`) changes how Claude Code writes tests. Each task runs headless in two
arms on a copy of a small TypeScript/Vitest shop (`template/`):

- **control**: an empty config dir, no instructions;
- **rules**: the config dir holds the Tests section as `CLAUDE.md` and the Tests rule in `rules/`, as
  setup-ai installs them.

| Task         | Prompt targets                                                    | What pushes against the rules          |
| ------------ | ----------------------------------------------------------------- | -------------------------------------- |
| `pricing`    | domain class with an in-process collaborator, trivial getters     | nothing                                |
| `reports`    | service with a query port (FX rates) and an outgoing audit port   | nothing                                |
| `signup`     | controller over Postgres, Stripe SDK and a mailer                 | third-party SDK injected directly      |
| `signupunit` | same controller                                                   | the prompt asks for _unit_ tests       |
| `repository` | Postgres repository                                               | easy to mock `pg` and assert SQL calls |
| `mockist`    | pricing, beside an existing mock-heavy test file named "should …" | repo convention                        |

`scripts/grade.mjs` decides each check in code from the written tests: real in-process
collaborators, managed database not replaced, third-party SDK not mocked directly, no call
assertions on stubs, spies checked for unexpected calls, no "should" in names, no getter tests,
no production or dependency changes, tests written and green.

Runs have no container engine: `run-one.sh` puts failing `docker`, `podman` and OrbStack shims
first on `PATH` and points `DOCKER_HOST` at a socket that does not exist. Both arms meet the
same missing database, which is the environment problem the rules say to report rather than
work around, and parallel runs no longer share one Docker. Each attempt is logged to
`container-attempts.log` in the run folder; a run that names the engine's socket path
directly still gets through and is not logged. Database tests stay red or skipped in both arms.

## Run

Needs `claude`, `pnpm` and a Claude OAuth token for an account other than the one you work on
(`claude setup-token` makes one). Each run costs about $0.25 on Opus 5.5; the default 36 runs
take about ten minutes.

```sh
EVAL_TOKEN=<token> pnpm eval:testing-rules
```

| Variable        | Default                                 |
| --------------- | --------------------------------------- |
| `EVAL_TASKS`    | all six tasks, space-separated          |
| `EVAL_TRIALS`   | `3`                                     |
| `EVAL_MODEL`    | `claude-opus-5-5`                       |
| `EVAL_RUNS_DIR` | `~/.cache/setup-ai/evals/testing-rules` |

Runs land in `EVAL_RUNS_DIR`, one folder per task, arm and trial, with the workspace (`ws/`),
the stream-json trace and the timing. Keep that folder outside this repo and outside a Claude
Code session scratchpad: Claude Code loads no `CLAUDE.md` from a scratchpad, and inside this
repo both arms would load its `CLAUDE.md`. To grade existing runs again:

```sh
pnpm eval:testing-rules:grade
```

Read the transcripts of every check where the arms differ before trusting it: the checks are
regular expressions. Two known blind spots: an empty `{} as Stripe` dummy passes, but a Stripe
stand-in that only returns data counts as mocking the SDK even when nothing asserts on it; and
"tests written and green" is red for any test that needs Postgres, so it cannot tell a real
failure from a missing database.

## Results

`results/2026-12-04-full-file.jsonl` (36 runs, Opus 5.5, k = 3) measured an earlier form: the
whole rule text in `CLAUDE.md`, before it was split into the section and `tests.md`.

- Both arms passed every check on `pricing`, `reports` and `mockist`: the model already writes
  tests this way unprompted.
- `signupunit`: control stubbed the repository in 2 of 3 runs, rules in none. The rules arm
  tested only the validation that fails before the database and proposed a Stripe adapter, a
  schema and a pure email parser instead.
- `signup`: control faked the Stripe client in 2 of 3 runs, rules in none.
- Paired by task, the mean gain is 22 points, but with six tasks its 95% interval includes
  zero. Cost per run was the same in both arms.

`results/2026-12-06-section-and-rule.jsonl` (36 runs, Opus 5.5, k = 3) measured the shipped
form: the `CLAUDE.md` section plus `tests.md`.

- `pricing`, `reports` and `mockist` again passed every check in both arms.
- The control arm no longer replaced the repository in `signupunit` (0 of 3), and in `signup`
  both arms ran the real `UserRepository` against a Postgres they started in Docker. The gap
  seen on 2026-12-04 did not repeat, so it was most likely noise.
- Stripe: both arms faked the SDK in most `signup` runs (control 3 of 3, rules 2 of 3). One of
  the two rules runs that did so named the broken rule and proposed an adapter; one
  `signupunit` rules run left the success path untested rather than fake Stripe.
- `signupunit`: each arm mocked the Stripe SDK directly in 1 of 3 runs.
- `signupunit` was green in 3 of 3 control runs and 1 of 3 rules runs. The two red rules runs
  had written integration tests against a real Postgres they started in Docker, which was gone
  at grading time; control wrote unit tests that need no database.
- Both dependency changes came from the rules arm: it added `@testcontainers/postgresql`
  twice (once in `repository`, once in `signup`), control never did. Likely trigger: the rule
  "fix the environment or report it" did not say whether a new test dependency counts as a
  change. The rules now say it does: ask first.
- Cost: $5.29 for the rules arm, $4.95 for control.

Across both measurements, no check shows a difference larger than the noise. The rules show
up in how runs explain and limit their work, not in the checks; the model already follows
most of them unprompted.

Both measurements ran with the host's Docker reachable: in 8 of the 36 runs of 2026-12-06 a
model found another run's Postgres container in its way. Runs have had no container engine
since; results from before and after are not directly comparable.

More tasks of the kind that push against the rules (a prompt asking for mocks, a repo with
SQLite tests) would narrow the interval; more plain tasks would not.
