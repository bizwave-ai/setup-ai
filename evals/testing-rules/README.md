# Testing rules eval

Checks whether the testing part of the Engineering rules (`payload/claude-md/testing.md` and
`payload/rules/tests.md`) changes how Claude Code writes tests. Each task runs headless in two
arms on a copy of a small TypeScript/Vitest shop (`template/`):

- **control**: an empty config dir, no instructions;
- **rules**: the config dir holds `testing.md` as `CLAUDE.md` and `tests.md` in `rules/`, as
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
no production or dependency changes, tests written and green. No Postgres runs during the
eval, so database tests stay red or skipped in both arms.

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
a run that starts its own Postgres in Docker shows red at grading time.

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

More tasks of the kind that push against the rules (a prompt asking for mocks, a repo with
SQLite tests) would narrow the interval; more plain tasks would not.
