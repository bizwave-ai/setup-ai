# Testing rules eval

Checks whether the testing part of the Engineering rules (`payload/claude-md/tests.md` and
`payload/rules/tests.md`) changes how an agent writes tests, on Claude Code, Codex and oh-my-pi.
Each task runs headless, in the [eval sandbox](../sandbox/README.md), in three arms on a copy of
a small TypeScript/Vitest shop (`template/`). Each arm's `HOME` is made by the setup-ai installer
itself (`--only engineering-rules --rules tests`):

- **control**: nothing installed;
- **rules**: what a user gets: the Tests section in the agent's instructions file
  (`CLAUDE.md` or `AGENTS.md`) and the Tests rule (Claude Code: `rules/`, loaded when a test
  file is read or written; Codex: `~/.agents/rules`, listed in an `AGENTS.md` index; oh-my-pi:
  `~/.agents/rules`, listed by its description);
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

Needs `pnpm` and the agent under test. Claude Code needs `EVAL_TOKEN`, an OAuth token for an
account other than the one you work on (`claude setup-token` makes one); Codex copies the login
in `~/.codex/auth.json`, oh-my-pi the auth in `~/.omp/agent/agent.db`.

```sh
EVAL_TOKEN=<token> pnpm eval:testing-rules                       # Claude Code, Opus 5.5
EVAL_HARNESS=codex pnpm eval:testing-rules                       # Codex, GPT-6.2 Sol
EVAL_HARNESS=omp EVAL_MODEL=zai/glm-5.4 pnpm eval:testing-rules  # oh-my-pi, any model it lists
pnpm eval:testing-rules:grade <runs dir>                         # grade existing runs again
```

| Variable             | Default                                                       |
| -------------------- | ------------------------------------------------------------- |
| `EVAL_HARNESS`       | `claude` (`codex`, `omp`)                                     |
| `EVAL_MODEL`         | `claude-opus-5-5`, `gpt-6.2-sol`, `zai/glm-5.4`               |
| `EVAL_TASKS`         | all six tasks, space-separated                                |
| `EVAL_ARMS`          | `control rules slim`                                          |
| `EVAL_TRIALS`        | `3`                                                           |
| `EVAL_JOBS`          | runs at once: 18 for Claude Code, 6 for Codex, 2 for oh-my-pi |
| `EVAL_RUNS_DIR`      | `$TMPDIR/setup-ai-evals/testing-rules/<harness>-<model>`      |
| `EVAL_CODEX_AUTH`    | `~/.codex/auth.json`                                          |
| `EVAL_OMP_AGENT_DIR` | `~/.omp/agent`                                                |

Runs land in `EVAL_RUNS_DIR`, one folder per task, arm and trial, with the workspace (`ws/`),
the run's `home/`, the trace and the timing. The arm homes and the installer's logs are in
`homes/`. The grader leaves out any run whose trace touched the operator's files.
54 runs take about ten minutes and $14 on Claude Code, and hours on oh-my-pi with GLM or
MiniMax, whose plans return 429 above a few parallel runs.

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
