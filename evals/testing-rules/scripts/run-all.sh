#!/usr/bin/env bash
# Runs every task in every arm on one harness and model, then grades.
# Usage: run-all.sh            (EVAL_HARNESS=claude needs EVAL_TOKEN, a Claude OAuth token)
# Optional: EVAL_HARNESS (claude|codex|omp), EVAL_MODEL, EVAL_TASKS, EVAL_ARMS, EVAL_TRIALS
# (default 3), EVAL_JOBS (runs at once), EVAL_RUNS_DIR, EVAL_CODEX_AUTH, EVAL_OMP_AGENT_DIR.
set -euo pipefail

SCRIPTS=$(cd "$(dirname "$0")" && pwd)
EVAL_DIR=$(dirname "$SCRIPTS")
REPO=$(cd "$EVAL_DIR/../.." && pwd)
HARNESS=${EVAL_HARNESS:-claude}
case $HARNESS in
  claude) MODEL=${EVAL_MODEL:-claude-opus-5-6} JOBS=${EVAL_JOBS:-18} AGENT_DIR=.claude INSTRUCTIONS=.claude/CLAUDE.md RULES_DIR=.claude/rules ;;
  codex) MODEL=${EVAL_MODEL:-gpt-6.2-sol} JOBS=${EVAL_JOBS:-6} AGENT_DIR=.codex INSTRUCTIONS=.codex/AGENTS.md RULES_DIR=.agents/rules ;;
  omp) MODEL=${EVAL_MODEL:-zai/glm-5.4} JOBS=${EVAL_JOBS:-2} AGENT_DIR=.omp/agent INSTRUCTIONS=.omp/agent/AGENTS.md RULES_DIR=.agents/rules ;;
  *) echo "unknown harness: $HARNESS" >&2; exit 2 ;;
esac
TMP=${TMPDIR:-/tmp}
RUNS=${EVAL_RUNS_DIR:-${TMP%/}/setup-ai-evals/testing-rules/$HARNESS-${MODEL//\//-}}
case "$RUNS" in /*) ;; *) RUNS="$PWD/$RUNS" ;; esac
TASKS=${EVAL_TASKS:-pricing signup reports signupunit repository mockist}
ARMS=${EVAL_ARMS:-control rules slim}
TRIALS=${EVAL_TRIALS:-3}
for arm in $ARMS; do
  case $arm in control | rules | slim) ;; *) echo "unknown arm: $arm" >&2; exit 2 ;; esac
done
if [ "$HARNESS" = claude ]; then : "${EVAL_TOKEN:?EVAL_TOKEN must hold a Claude OAuth token}"; fi
export EVAL_TOKEN EVAL_HARNESS=$HARNESS EVAL_MODEL=$MODEL EVAL_RUNS_DIR=$RUNS

mkdir -p "$RUNS"
rm -rf "$RUNS/template" "$RUNS/homes"
cp -R "$EVAL_DIR/template" "$RUNS/template"
pnpm -C "$RUNS/template" install --silent
pnpm -C "$REPO" -s build > /dev/null

# One HOME per arm, made by the setup-ai installer itself, so the rules arm holds exactly what a
# user without the test-writing plugin gets: the Tests section in the agent's instructions file and
# the Tests rule (Claude Code in rules/, Codex and oh-my-pi in ~/.agents/rules, Codex with an index
# in AGENTS.md). Tests brings that plugin along, so a stand-in for the plugin CLIs refuses it and
# the installer falls back to the rule file. The slim arm is the same install with the section cut
# back to its opening paragraph, to show whether the rest of the section earns its place in every
# session. Other agents' dirs are removed so a run sees only its own harness's config.
NO_PLUGINS=$RUNS/no-plugins
mkdir -p "$NO_PLUGINS"
for cli in claude omp; do
  printf '#!/bin/sh\necho "the eval installs no plugins" >&2\nexit 1\n' > "$NO_PLUGINS/$cli"
  chmod +x "$NO_PLUGINS/$cli"
done

for arm in $ARMS; do
  h=$RUNS/homes/$arm
  mkdir -p "$h/$AGENT_DIR"
  if [ "$arm" != control ]; then
    # It exits 1 because of the refused plugin, so the files decide whether the install worked.
    env -i HOME="$h" PATH="$NO_PLUGINS:$PATH" TMPDIR="$TMP" node "$REPO/dist/cli.mjs" -y \
      --only engineering-rules --rules tests --global engineering-rules > "$h.install.log" 2>&1 || true
    if ! grep -qs 'setup-ai:tests' "$h/$INSTRUCTIONS" || [ ! -s "$h/$RULES_DIR/tests.md" ]; then
      echo "$arm arm: the Tests section or rule is missing; see $h.install.log" >&2
      exit 2
    fi
    for other in .claude .codex .omp .agents; do
      case "$HARNESS:$other" in
        claude:.claude | codex:.codex | codex:.agents | omp:.omp | omp:.agents) ;;
        *) rm -rf "${h:?}/$other" ;;
      esac
    done
  fi
  if [ "$arm" = slim ]; then
    file=$h/$INSTRUCTIONS
    awk '/^Decide what to test/ { cut = 1 } /<!-- \/setup-ai:tests -->/ { cut = 0 } !cut' \
      "$file" > "$file.slim"
    if cmp -s "$file" "$file.slim"; then
      echo "slim arm: no 'Decide what to test' line in $file; update the cut in run-all.sh" >&2
      exit 2
    fi
    mv "$file.slim" "$file"
  fi
done

final_answer() {
  case $HARNESS in
    claude) grep '"type":"result"' "$1/trace.jsonl" ;;
    codex) cat "$1/last.md" ;;
    # Its trace format is not known here, so a word it read with a tool passes too.
    omp) cat "$1/trace.jsonl" ;;
  esac
}

# An agent that silently skips its instructions file makes every arm behave like control, and the
# grades look like a real result. Claude Code did that with runs under /private/tmp/claude-<uid>.
# So one run first has to repeat a word that only the instructions file holds.
check_instructions_load() {
  local arm=$1 home=$RUNS/homes/canary run=$RUNS/canary-canary-0 word=canary-$RANDOM$RANDOM
  rm -rf "$home"
  cp -R "$RUNS/homes/$arm" "$home"
  printf '\nThe eval canary word is %s.\n' "$word" >> "$home/$INSTRUCTIONS"

  "$SCRIPTS/run-one.sh" canary canary 0 > /dev/null
  # Without its workspace the grader skips this run.
  rm -rf "$home" "$run/ws"
  if grep -qs 'exited with' "$run/stderr.log"; then
    echo "the run that checks $INSTRUCTIONS failed; see $run/stderr.log and $run/trace.jsonl" >&2
    exit 3
  fi
  # Not grep -q: it would close the pipe early, which pipefail reports as a miss.
  if ! final_answer "$run" | grep "$word" > /dev/null; then
    echo "$HARNESS did not load $INSTRUCTIONS in $RUNS, so the arms would not differ; see $run" >&2
    exit 3
  fi
  rm -rf "$run"
}

for arm in $ARMS; do
  if [ "$arm" != control ]; then
    check_instructions_load "$arm"
    break
  fi
done

for trial in $(seq 1 "$TRIALS"); do
  for task in $TASKS; do
    for arm in $ARMS; do echo "$task $arm $trial"; done
  done
done | xargs -P "$JOBS" -L 1 "$SCRIPTS/run-one.sh"

node "$SCRIPTS/grade.mjs" "$RUNS"
