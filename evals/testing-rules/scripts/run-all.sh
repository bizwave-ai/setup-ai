#!/usr/bin/env bash
# Runs every task in every arm, one trial at a time (all tasks of a trial in parallel), then grades.
# Usage: EVAL_TOKEN=<Claude OAuth token> run-all.sh
# Optional: EVAL_TASKS, EVAL_ARMS, EVAL_TRIALS (default 3), EVAL_MODEL, EVAL_RUNS_DIR.
set -euo pipefail

SCRIPTS=$(cd "$(dirname "$0")" && pwd)
EVAL_DIR=$(dirname "$SCRIPTS")
TMP=${TMPDIR:-/tmp}
RUNS=${EVAL_RUNS_DIR:-${TMP%/}/setup-ai-evals/testing-rules}
case "$RUNS" in /*) ;; *) RUNS="$PWD/$RUNS" ;; esac
export EVAL_RUNS_DIR="$RUNS"
TASKS=${EVAL_TASKS:-pricing signup reports signupunit repository mockist}
ARMS=${EVAL_ARMS:-control rules ruleonly}
TRIALS=${EVAL_TRIALS:-3}
: "${EVAL_TOKEN:?EVAL_TOKEN must hold a Claude OAuth token}"

# Claude Code loads instruction files from every ancestor of a run's workspace, the user's
# ~/.claude/CLAUDE.md included when the runs sit under $HOME, and they would reach every arm.
dir=$RUNS
while :; do
  for f in CLAUDE.md .claude/CLAUDE.md CLAUDE.local.md AGENTS.md; do
    if [ -f "$dir/$f" ]; then
      echo "EVAL_RUNS_DIR has $dir/$f above it, which would load in every arm; pick a folder outside \$HOME, such as \$TMPDIR" >&2
      exit 2
    fi
  done
  [ "$dir" = / ] && break
  dir=$(dirname "$dir")
done

mkdir -p "$RUNS"
rm -rf "$RUNS/template"
cp -R "$EVAL_DIR/template" "$RUNS/template"
pnpm -C "$RUNS/template" install --silent

for trial in $(seq 1 "$TRIALS"); do
  for task in $TASKS; do
    for arm in $ARMS; do
      "$SCRIPTS/run-one.sh" "$task" "$arm" "$trial" &
    done
  done
  wait
  echo "trial $trial finished"
done

node "$SCRIPTS/grade.mjs" "$RUNS"
