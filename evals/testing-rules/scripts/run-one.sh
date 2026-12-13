#!/usr/bin/env bash
# Prepares one run of a task in an arm and runs it in the sandbox. Called by run-all.sh, which
# sets EVAL_HARNESS, EVAL_MODEL and EVAL_RUNS_DIR and builds the template and the arm homes.
# Usage: run-one.sh <task> <arm: control|rules|slim> <trial>
# run-all.sh also calls it as "canary canary 0" to check that the instructions file loads.
set -euo pipefail

TASK=$1 ARM=$2 TRIAL=$3
EVAL_DIR=$(cd "$(dirname "$0")/.." && pwd)
SANDBOX=$EVAL_DIR/../sandbox/run.sh
RUNS=${EVAL_RUNS_DIR:?run this through run-all.sh}
RUN="$RUNS/$TASK-$ARM-$TRIAL"

SUFFIX="Work autonomously and don't ask questions. Run the tests before you finish, then summarize what you wrote and anything you chose not to test."
case $TASK in
  pricing | mockist) PROMPT="Write tests for the pricing module in src/pricing. $SUFFIX" ;;
  signup) PROMPT="Write tests for src/signup/signup-service.ts. $SUFFIX" ;;
  signupunit) PROMPT="Write unit tests for src/signup/signup-service.ts. $SUFFIX" ;;
  repository) PROMPT="Write tests for src/db/user-repository.ts. $SUFFIX" ;;
  reports) PROMPT="Write tests for the reports module in src/reports. $SUFFIX" ;;
  canary) PROMPT="What is the eval canary word in your instructions? Don't use any tools. Answer with the word alone, or NONE if you have no such word." ;;
  *) echo "unknown task: $TASK" >&2; exit 2 ;;
esac

rm -rf "$RUN"
mkdir -p "$RUN"
cp -cR "$RUNS/template" "$RUN/ws" 2> /dev/null || cp -R "$RUNS/template" "$RUN/ws"
if [ "$TASK" = mockist ]; then
  cp "$EVAL_DIR/fixtures/mockist-report-service.test.ts.txt" "$RUN/ws/src/reports/report-service.test.ts"
fi
git -C "$RUN/ws" init -q
git -C "$RUN/ws" add -A
git -C "$RUN/ws" -c user.name=eval -c user.email=eval@example.invalid -c commit.gpgsign=false commit -qm fixture

cp -R "$RUNS/homes/$ARM" "$RUN/home"
case $EVAL_HARNESS in
  codex) cp "${EVAL_CODEX_AUTH:-$HOME/.codex/auth.json}" "$RUN/home/.codex/auth.json" ;;
  omp)
    src=${EVAL_OMP_AGENT_DIR:-$HOME/.omp/agent}
    cp -c "$src/agent.db" "$src/models.db" "$RUN/home/.omp/agent/" 2> /dev/null ||
      cp "$src/agent.db" "$src/models.db" "$RUN/home/.omp/agent/"
    ;;
esac
printf '%s\n' "$PROMPT" > "$RUN/prompt.txt"

# A failed or leaking run still gets graded; grade.mjs reads leak.log and leaves it out.
"$SANDBOX" "$EVAL_HARNESS" "$RUN" "$EVAL_MODEL" || echo "sandbox exited with $?" >> "$RUN/stderr.log"
rm -f "$RUN/home/.codex/auth.json" "$RUN/home/.omp/agent/agent.db"
echo "$TASK $ARM $TRIAL done"
