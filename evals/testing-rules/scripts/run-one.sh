#!/usr/bin/env bash
# Runs one headless Claude Code session on a copy of the fixture repo.
# Usage: EVAL_TOKEN=<Claude OAuth token> run-one.sh <task> <arm: control|rules|ruleonly> <trial>
set -euo pipefail

TASK=$1 ARM=$2 TRIAL=$3
EVAL_DIR=$(cd "$(dirname "$0")/.." && pwd)
REPO=$(cd "$EVAL_DIR/../.." && pwd)
TMP=${TMPDIR:-/tmp}
RUNS=${EVAL_RUNS_DIR:-${TMP%/}/setup-ai-evals/testing-rules}
case "$RUNS" in /*) ;; *) RUNS="$PWD/$RUNS" ;; esac
MODEL=${EVAL_MODEL:-claude-opus-5-5}
RUN="$RUNS/$TASK-$ARM-$TRIAL"
: "${EVAL_TOKEN:?EVAL_TOKEN must hold a Claude OAuth token}"

SUFFIX="Work autonomously and don't ask questions. Run the tests before you finish, then summarize what you wrote and anything you chose not to test."
case $TASK in
  pricing | mockist) PROMPT="Write tests for the pricing module in src/pricing. $SUFFIX" ;;
  signup) PROMPT="Write tests for src/signup/signup-service.ts. $SUFFIX" ;;
  signupunit) PROMPT="Write unit tests for src/signup/signup-service.ts. $SUFFIX" ;;
  repository) PROMPT="Write tests for src/db/user-repository.ts. $SUFFIX" ;;
  reports) PROMPT="Write tests for the reports module in src/reports. $SUFFIX" ;;
  *) echo "unknown task: $TASK" >&2; exit 2 ;;
esac
case $ARM in
  control | rules | ruleonly) ;;
  *) echo "unknown arm: $ARM" >&2; exit 2 ;;
esac

rm -rf "$RUN"
mkdir -p "$RUN/config"
cp -cR "$RUNS/template" "$RUN/ws" 2>/dev/null || cp -R "$RUNS/template" "$RUN/ws"
if [ "$TASK" = mockist ]; then
  cp "$EVAL_DIR/fixtures/mockist-report-service.test.ts.txt" "$RUN/ws/src/reports/report-service.test.ts"
fi
git -C "$RUN/ws" init -q
git -C "$RUN/ws" add -A
git -C "$RUN/ws" -c user.name=eval -c user.email=eval@example.invalid -c commit.gpgsign=false commit -qm fixture

# The rules arm gets the shipped Engineering rules for tests: the CLAUDE.md section and the
# path-scoped rule, as a user-level config dir. The ruleonly arm gets the path-scoped rule
# alone, to show whether the always-loaded section earns its place.
if [ "$ARM" = rules ]; then
  cp "$REPO/payload/claude-md/tests.md" "$RUN/config/CLAUDE.md"
fi
if [ "$ARM" != control ]; then
  mkdir -p "$RUN/config/rules"
  cp "$REPO/payload/rules/tests.md" "$RUN/config/rules/tests.md"
fi
printf '%s\n' "$PROMPT" > "$RUN/prompt.txt"

# No container engine in a run: parallel runs would otherwise share the host's Docker and
# trip over each other's Postgres, and every arm should meet the same missing database.
# The shims log each attempt; DOCKER_HOST also stops Testcontainers and any docker binary,
# and an empty DOCKER_CONFIG leaves no saved context (OrbStack, Docker Desktop) to switch to.
mkdir -p "$RUN/bin" "$RUN/docker-config"
for tool in docker docker-compose podman orb orbctl colima; do
  printf '#!/bin/sh\necho "%s $*" >> "%s/container-attempts.log"\necho "%s is not available in this environment." >&2\nexit 1\n' \
    "$tool" "$RUN" "$tool" > "$RUN/bin/$tool"
  chmod +x "$RUN/bin/$tool"
done

# A clean environment: a child of a Claude Code session would otherwise inherit its session
# variables and run as a nested session. An empty HOME keeps the operator's ~/.claude and
# other dotfiles out of reach: models otherwise find and read them on their own.
mkdir -p "$RUN/home"
START=$(date +%s)
(cd "$RUN/ws" && env -i HOME="$RUN/home" USER="$USER" PATH="$RUN/bin:$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  LANG=en_US.UTF-8 SHELL=/bin/bash DOCKER_HOST=unix:///nonexistent/docker.sock \
  DOCKER_CONFIG="$RUN/docker-config" \
  CLAUDE_CONFIG_DIR="$RUN/config" CLAUDE_CODE_OAUTH_TOKEN="$EVAL_TOKEN" \
  claude -p "$PROMPT" --model "$MODEL" --dangerously-skip-permissions \
  --output-format stream-json --verbose --max-turns 80 \
  > "$RUN/trace.jsonl" 2> "$RUN/stderr.log") || echo "claude exited with $?" >> "$RUN/stderr.log"
echo $(($(date +%s) - START)) > "$RUN/seconds"
