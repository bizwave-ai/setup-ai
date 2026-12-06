#!/usr/bin/env bash
# Runs every task in both arms, one trial at a time (all tasks of a trial in parallel), then grades.
# Usage: EVAL_TOKEN=<Claude OAuth token> run-all.sh
# Optional: EVAL_TASKS, EVAL_TRIALS (default 3), EVAL_MODEL, EVAL_RUNS_DIR.
set -euo pipefail

SCRIPTS=$(cd "$(dirname "$0")" && pwd)
EVAL_DIR=$(dirname "$SCRIPTS")
RUNS=${EVAL_RUNS_DIR:-$HOME/.cache/setup-ai/evals/testing-rules}
case "$RUNS" in /*) ;; *) RUNS="$PWD/$RUNS" ;; esac
export EVAL_RUNS_DIR="$RUNS"
REPO=$(cd "$EVAL_DIR/../.." && pwd)
TASKS=${EVAL_TASKS:-pricing signup reports signupunit repository mockist}
TRIALS=${EVAL_TRIALS:-3}
: "${EVAL_TOKEN:?EVAL_TOKEN must hold a Claude OAuth token}"

# A run inside this repo would load its CLAUDE.md as an ancestor in both arms.
case "$RUNS" in "$REPO" | "$REPO"/*)
  echo "EVAL_RUNS_DIR must be outside the setup-ai repo: its CLAUDE.md would load in both arms" >&2
  exit 2
  ;;
esac

mkdir -p "$RUNS"
rm -rf "$RUNS/template"
cp -R "$EVAL_DIR/template" "$RUNS/template"
pnpm -C "$RUNS/template" install --silent

for trial in $(seq 1 "$TRIALS"); do
  for task in $TASKS; do
    for arm in control rules; do
      "$SCRIPTS/run-one.sh" "$task" "$arm" "$trial" &
    done
  done
  wait
  echo "trial $trial finished"
done

node "$SCRIPTS/grade.mjs" "$RUNS"
