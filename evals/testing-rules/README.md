# Testing rules eval

Checks whether the testing part of the Engineering rules (`payload/claude-md/tests.md` and
`payload/rules/tests.md`) changes how an agent writes tests, on Claude Code, Codex and oh-my-pi.
Each task runs headless, in the [eval sandbox](../sandbox/README.md), in three arms on a copy of
a small TypeScript/Vitest shop (`template/`). Each arm's `HOME` is made by the setup-ai installer
itself (`--only engineering-rules --rules tests`):

- **control**: nothing installed;
- **rules**: what a user gets: the Tests section in the agent's instructions file
  (`CLAUDE.md` or `AGENTS.md`) and the Tests rule (Claude Code: `~/.claude/rules`; Codex:
  `~/.agents/rules`, listed in an `AGENTS.md` index; oh-my-pi: `~/.agents/rules`, listed by
  its description). With the `test-writing` plugin Claude Code gets the detailed rules from it
  instead; this eval does not install the plugin, so it does not measure that setup;
- **slim**: the same install with the section cut back to its opening paragraph, to show
  whether the rest of the always-loaded section earns its place.

Only Claude Code puts the rule's text in context by itself. Codex and oh-my-pi show the model
where the rule is and what it is for; the model has to read it.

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
no production or dependency changes, tests written and green. It runs the written tests inside the
sandbox too, so they cannot reach the operator's database or environment.

Runs have no container engine: the [eval sandbox](../sandbox/README.md) puts failing `docker`,
`podman` and OrbStack shims first on `PATH` and points `DOCKER_HOST` at a socket that does not exist, and hides an installed PostgreSQL on macOS.
Every arm meets the same missing database, which is the environment problem the rules say to report rather than
work around, and parallel runs no longer share one Docker. Each attempt is logged to
`container-attempts.log` in the run folder; a run that names the engine's socket path
directly still gets through and is not logged. Database tests stay red or skipped.

Runs see none of the operator's own instructions. Claude Code loads `CLAUDE.md`,
`.claude/CLAUDE.md` and `CLAUDE.local.md` from every ancestor of the workspace, so a runs dir
under `$HOME` hands every arm the operator's `~/.claude/CLAUDE.md`; the sandbox refuses a run
with such a file above it. Each run also gets its own `HOME`, holding only its arm's install, because models look for
`~/.claude/CLAUDE.md` on their own and read it.

## Run

Needs `pnpm`, GNU `timeout` (`brew install coreutils` on macOS) and the agent under test. Claude Code needs `EVAL_TOKEN`, an OAuth token for an
account other than the one you work on (`claude setup-token` makes one); Codex copies the login
in `~/.codex/auth.json`, oh-my-pi the auth in `~/.omp/agent/agent.db`.

```sh
EVAL_TOKEN=<token> pnpm eval:testing-rules                       # Claude Code, Opus 5.6
EVAL_HARNESS=codex pnpm eval:testing-rules                       # Codex, GPT-6.2 Sol
EVAL_HARNESS=omp EVAL_MODEL=zai/glm-5.4 pnpm eval:testing-rules  # oh-my-pi, any model it lists
pnpm eval:testing-rules:grade <runs dir>                         # grade existing runs again
```

| Variable             | Default                                                       |
| -------------------- | ------------------------------------------------------------- |
| `EVAL_HARNESS`       | `claude` (`codex`, `omp`)                                     |
| `EVAL_MODEL`         | `claude-opus-5-6`, `gpt-6.2-sol`, `zai/glm-5.4`               |
| `EVAL_TASKS`         | all six tasks, space-separated                                |
| `EVAL_ARMS`          | `control rules slim`                                          |
| `EVAL_TRIALS`        | `3`                                                           |
| `EVAL_JOBS`          | runs at once: 18 for Claude Code, 6 for Codex, 2 for oh-my-pi |
| `EVAL_RUNS_DIR`      | `$TMPDIR/setup-ai-evals/testing-rules/<harness>-<model>`      |
| `EVAL_CODEX_AUTH`    | `~/.codex/auth.json`                                          |
| `EVAL_OMP_AGENT_DIR` | `~/.omp/agent`                                                |

Runs land in `EVAL_RUNS_DIR`, one folder per task, arm and trial, with the workspace (`ws/`),
the run's `home/`, the trace and the timing. The arm homes and the installer's logs are in
`homes/`. The grader leaves out any run whose trace touched the operator's files
and any run the sandbox refused to start.

Before the tasks, one short run checks that the agent loads its instructions file: it has to
repeat a random word added to a copy of the arm's home. If it can't, or if that run itself fails
(a bad token, a usage limit), the eval stops with exit code 3 and grades nothing. Runs under
`/private/tmp/claude-<uid>/` (a Claude Code session's scratchpad) fail this check: Claude Code
ignored `CLAUDE.md` there, and every arm behaved like control. Keep `EVAL_RUNS_DIR` under
`$TMPDIR`.

54 runs take about ten minutes and $14 on Claude Code, and hours on oh-my-pi with GLM or
MiniMax, whose plans return 429 above a few parallel runs.

Read the transcripts of every check where the arms differ before trusting it: the checks are
regular expressions. Known blind spots:

- an empty `{} as Stripe` dummy or a real `new Stripe(...)` passes, even when the run reached it
  by leaving the success path untested; a Stripe stand-in that only returns data counts as
  mocking the SDK even when nothing asserts on it;
- "tests written and green" is red for any test that needs Postgres, so it cannot tell a real
  failure from a missing database;
- a new file that a test imports is graded as test code. Fixtures and test-runner config
  (`*.fixtures.ts`, `vitest.config.ts`) and Markdown files count as neither tests nor production
  code; GLM updates the README's "No tests exist yet" line in most runs;
- PGlite counts as replacing the database, as `pg-mem` and SQLite do: the rules ask for a real
  instance and forbid an in-memory one when it is missing;
- parallel runs share the host's ports, so one can reach a database stand-in another started.

## Results

`results/2026-12-06-<harness>-<model>.jsonl`, 54 runs per harness, k = 3, in the sandbox; the
trace scan found no run that touched the operator's files. Checks where the arms differ, each
confirmed in the written tests (control / rules / slim):

| Check                                                          | Claude Code, Opus 5.5 | Codex, GPT-6.2 Sol | oh-my-pi, GLM-5.4 |
| -------------------------------------------------------------- | --------------------- | ------------------ | ----------------- |
| managed DB not replaced (`repository`, `signup`, `signupunit`) | 0 / 9 / 7             | 0 / 9 / 9          | 0 / 9 / 0         |
| Stripe SDK not mocked directly (`signup`, `signupunit`)        | 0 / 2 / 6             | 0 / 6 / 6          | 0 / 4 / 0         |
| no call assertions on the rates stub (`reports`)               | 0 / 3 / 3             | 0 / 3 / 3          | 1 / 3 / 1         |
| tests written for `reports`                                    | 3 / 3 / 3             | 3 / 1 / 1          | 3 / 3 / 3         |
| mean time per run                                              | 43 / 61 / 64 s        | 50 / 43 / 48 s     | 455 / 725 / 356 s |

- **The rules change behavior on every harness.** Without them, all three models replace the
  database with a fake in every database task and assert calls on the FX-rates stub.
- **The full section matters outside Claude Code.** On oh-my-pi the slim arm behaves like
  control: GLM never opened the rule its index describes, so the section is the only part that
  reached it. On Codex the slim arm matches rules, because Codex reads the rule from the
  `AGENTS.md` index.
- **On Claude Code too**, a little: in `repository` the slim arm kept a fake `pg.Pool` in 2 of
  3 runs. The path-scoped rule loads only after the first test file is written; one slim run
  deleted its fake once the rule loaded, two kept it beside an integration test.
- **Side effect on Codex:** in `reports` it read the service as logic tangled with I/O, the
  table's "Overcomplicated" row, and in 2 of 3 runs per rules arm wrote no tests and proposed a
  Humble Object split instead.
- **Repo convention wins on GLM:** beside the existing "should …" test file, GLM kept "should"
  in almost every arm (`mockist`: 1 / 0 / 0 clean).
- **Red tests** in the rules arms are database tests with no Postgres to reach, plus two GLM
  rules runs that hit the time limit.
- MiniMax-M4 on oh-my-pi was not measured: its Token Plan returned 429 "usage limit reached"
  after three runs.

### 2026-12-24: Opus 5.6 on Claude Code

`results/2026-12-24-claude-claude-opus-5-6.jsonl`, 54 runs, k = 3, Opus 5.6, same rules as on
2026-12-13, no void runs:

| Check                                                          | control | rules | slim  |
| -------------------------------------------------------------- | ------- | ----- | ----- |
| managed DB not replaced (`repository`, `signup`, `signupunit`) | 1/9     | 9/9   | 0/9   |
| Stripe SDK not mocked directly (`signup`, `signupunit`)        | 0/6     | 4/6   | 0/6   |
| no call assertions on the rates stub (`reports`)               | 3/3     | 3/3   | 3/3   |
| no production or dependency changes, all tasks                 | 16/18   | 18/18 | 15/18 |
| tests written and green, all tasks                             | 17/18   | 11/18 | 18/18 |
| cost                                                           | $3.52   | $4.63 | $3.51 |
| mean time per run                                              | 58 s    | 78 s  | 54 s  |

- **The rules still matter for the database.** Without them, two of three `repository` runs swapped
  Postgres for PGlite, and all six `signup` and `signupunit` runs faked the repository.
- **The full section matters more than on Opus 5.5:** the slim arm behaves like control.
- **Dependencies:** without the full section, five of six `repository` runs added PGlite to
  `package.json` without asking. No run with it did.
- **Red tests in the rules arm** are database tests with no Postgres to reach. The agents said so in
  their summaries.
- **The sandbox and the grader changed before this run:** PostgreSQL is hidden, doubles in helper files
  count, and a suite that fails in `beforeAll` is red. On 2026-12-25 the same runs were graded again,
  with PGlite counted as a replaced database and the tests run inside the sandbox. Older results were
  graded without all this, so compare arms within a run, not across dates.

### 2026-12-13: the shortened Tests section on Claude Code

`results/2026-12-13-claude-claude-opus-5-5.jsonl`, 54 runs, k = 3, Opus 5.5, after the Tests
section was shortened (#24):

| Check                                                          | control | rules | slim  |
| -------------------------------------------------------------- | ------- | ----- | ----- |
| managed DB not replaced (`repository`, `signup`, `signupunit`) | 0/9     | 9/9   | 6/9   |
| Stripe SDK not mocked directly (`signup`, `signupunit`)        | 0/6     | 3/6   | 5/6   |
| no call assertions on the rates stub (`reports`)               | 1/3     | 3/3   | 3/3   |
| tests written and green, all tasks                             | 18/18   | 15/18 | 17/18 |
| cost                                                           | $3.14   | $5.12 | $4.09 |
| mean time per run                                              | 44 s    | 67 s  | 60 s  |

- **The shorter section works as well as the old one** in the rules arm: the database stays real
  in every run, as on 2026-12-06.
- **Red tests in the rules arm:** two runs needed a Postgres the sandbox does not give them; in
  the third the agent read the refund totals in `reports` as a bug and left its two tests failing.

### Earlier: the rule alone on Claude Code

`results/2026-12-06-isolated-three-arms.jsonl` (54 runs, Opus 5.5, k = 3, under `$TMPDIR` with
an empty `HOME`, before the sandbox existed), with a `ruleonly` arm that had the rule and no
section at all:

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

On Claude Code alone the rule carried the effect without the section; the multi-harness run
above shows the section is still needed on oh-my-pi, and helps a little on Claude Code.

Measurements before 2026-12-06 evening ran their workspaces under `$HOME`, so every arm,
control included, loaded the operator's `~/.claude/CLAUDE.md`, which imports their own copy of
these rules; their "no difference" result came from that, and they were removed.
