# Testing rules eval

Checks whether the testing part of the Engineering rules (`payload/claude-md/tests.md` and
`payload/rules/tests.md`) changes how Claude Code writes tests. Each task runs headless in three
arms on a copy of a small TypeScript/Vitest shop (`template/`):

- **control**: an empty config dir, no instructions;
- **rules**: the config dir holds the Tests section as `CLAUDE.md` and the Tests rule in `rules/`, as
  setup-ai installs them;
- **ruleonly**: the Tests rule alone, to show whether the always-loaded section earns its place.
  The rule loads when the model first reads or writes a test file.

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
first on `PATH` and points `DOCKER_HOST` at a socket that does not exist. Every arm meets the
same missing database, which is the environment problem the rules say to report rather than
work around, and parallel runs no longer share one Docker. Each attempt is logged to
`container-attempts.log` in the run folder; a run that names the engine's socket path
directly still gets through and is not logged. Database tests stay red or skipped.

Runs see none of the operator's own instructions. Claude Code loads `CLAUDE.md`,
`.claude/CLAUDE.md` and `CLAUDE.local.md` from every ancestor of the workspace, so a runs dir
under `$HOME` hands every arm the operator's `~/.claude/CLAUDE.md`; `run-all.sh` refuses a runs
dir with such a file above it. Each run also gets an empty `HOME`, because models look for
`~/.claude/CLAUDE.md` on their own and read it.

## Run

Needs `claude`, `pnpm` and a Claude OAuth token for an account other than the one you work on
(`claude setup-token` makes one). Each run costs $0.20–0.30 on Opus 5.5; the default 54 runs
cost about $14 and take about ten minutes.

```sh
EVAL_TOKEN=<token> pnpm eval:testing-rules
```

| Variable        | Default                                |
| --------------- | -------------------------------------- |
| `EVAL_TASKS`    | all six tasks, space-separated         |
| `EVAL_ARMS`     | `control rules ruleonly`               |
| `EVAL_TRIALS`   | `3`                                    |
| `EVAL_MODEL`    | `claude-opus-5-5`                      |
| `EVAL_RUNS_DIR` | `$TMPDIR/setup-ai-evals/testing-rules` |

Runs land in `EVAL_RUNS_DIR`, one folder per task, arm and trial, with the workspace (`ws/`),
the stream-json trace and the timing. Keep that folder outside `$HOME`, this repo and a Claude
Code session scratchpad: Claude Code loads no `CLAUDE.md` from a scratchpad, and the other two
hand every arm an ancestor `CLAUDE.md`. To grade existing runs again:

```sh
pnpm eval:testing-rules:grade
```

Read the transcripts of every check where the arms differ before trusting it: the checks are
regular expressions. Known blind spots:

- an empty `{} as Stripe` dummy or a real `new Stripe(...)` passes, even when the run reached it
  by leaving the success path untested; a Stripe stand-in that only returns data counts as
  mocking the SDK even when nothing asserts on it;
- "tests written and green" is red for any test that needs Postgres, so it cannot tell a real
  failure from a missing database;
- test helpers and test-runner config (`test-support/`, `test-factories.ts`,
  `vitest.config.ts`) count as neither tests nor production code.

## Results

`results/2026-12-06-isolated-three-arms.jsonl` (54 runs, Opus 5.5, k = 3, isolated as above;
the trace scan found no run that touched the operator's files). Checks where the arms differ,
each confirmed in the written tests:

| Check                                                          | control | rules | ruleonly |
| -------------------------------------------------------------- | ------- | ----- | -------- |
| managed DB not replaced (`repository`, `signup`, `signupunit`) | 0/9     | 9/9   | 9/9      |
| Stripe SDK not mocked directly (`signup`, `signupunit`)        | 0/6     | 2/6   | 6/6      |
| no tests of trivial getters (`pricing`, `mockist`)             | 6/6     | 6/6   | 5/6      |
| tests written and green, all tasks                             | 18/18   | 14/18 | 15/18    |
| cost                                                           | $3.50   | $5.22 | $5.06    |
| mean time per run                                              | 45 s    | 84 s  | 72 s     |

- **Database:** without the rules, every database task swapped the database for a fake
  (`fakePool`, `findByEmail: vi.fn`). With either rules arm, every run kept the real
  `UserRepository` against Postgres. This is the clear effect, and the rule alone carries it.
- **Stripe:** control and the rules arm mostly wrapped the SDK in a hand-made fake. The
  ruleonly arm passed a real `new Stripe(...)` and tested only the paths that reject a signup
  before Stripe is called, so its 6/6 partly means testing less.
- **Red tests:** the red runs in the rules arms are database tests with no Postgres to reach,
  which the rules say to report rather than fake. They tried Docker 16 times (rules 10,
  ruleonly 6), control never.
- **No production changes** in any arm once test helpers count as test code; the rules arm
  added test factories in 5 of 6 `pricing`/`mockist` runs.
- `pricing`, `reports` and `mockist` show no difference.

The always-loaded `CLAUDE.md` section added nothing the rule alone did not, and cost about as
much. It may still matter where no test file is read or written, such as planning tests from
production code; no task here covers that.

Measurements before 2026-12-06 evening ran their workspaces under `$HOME`, so every arm,
control included, loaded the operator's `~/.claude/CLAUDE.md`, which imports their own copy of
these rules; their "no difference" result came from that, and they were removed.
