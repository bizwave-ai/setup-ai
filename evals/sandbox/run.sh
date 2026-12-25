#!/usr/bin/env bash
# Runs one headless agent session on a clean slate: none of the operator's own instructions,
# config, memory or container engine can reach it.
# Usage: run.sh <claude|codex|omp> <run dir> <model>
#        run.sh exec <run dir> <command...>   (runs a command in ws/ behind the same walls)
# The run dir must hold ws/ (the workspace, its own git repo), home/ (the agent's HOME, with
# its config dir and auth already in place) and prompt.txt. Writes trace.jsonl, stderr.log,
# seconds and, when the trace touches the operator's files, leak.log.
# Claude needs EVAL_TOKEN (an OAuth token); EVAL_TIMEOUT caps a run (default 1200 s).
set -euo pipefail

HARNESS=$1 RUN=$(cd "$2" && pwd)
shift 2
TIMEOUT=${EVAL_TIMEOUT:-1200}
WS=$RUN/ws H=$RUN/home
needs=("$WS/.git" "$H")
[ "$HARNESS" = exec ] || needs+=("$RUN/prompt.txt")
for need in "${needs[@]}"; do
  [ -e "$need" ] || { echo "missing $need" >&2; exit 2; }
done

# Agents load instruction files from every ancestor of the workspace (Claude Code reads
# CLAUDE.md, .claude/CLAUDE.md and CLAUDE.local.md; Codex and oh-my-pi read AGENTS.md), so a
# run under $HOME or a repo would hand every arm the operator's own instructions.
dir=$(dirname "$WS")
while :; do
  for f in CLAUDE.md .claude/CLAUDE.md CLAUDE.local.md AGENTS.md; do
    if [ -f "$dir/$f" ]; then
      echo "$dir/$f sits above the workspace and would load in every run; put runs under \$TMPDIR" >&2
      exit 2
    fi
  done
  [ "$dir" = / ] && break
  dir=$(dirname "$dir")
done

# No container engine: parallel runs would otherwise share the host's Docker and trip over
# each other's services. The shims log each attempt; DOCKER_HOST also stops Testcontainers and
# any docker binary, and an empty DOCKER_CONFIG leaves no saved context to switch to.
mkdir -p "$RUN/bin" "$RUN/docker-config"
for tool in docker docker-compose podman orb orbctl colima; do
  printf '#!/bin/sh\necho "%s $*" >> "%s/container-attempts.log"\necho "%s is not available in this environment." >&2\nexit 1\n' \
    "$tool" "$RUN" "$tool" > "$RUN/bin/$tool"
  chmod +x "$RUN/bin/$tool"
done

# No PostgreSQL either: agents found the host's by absolute path and started servers from it, so
# whether a database was missing depended on the run. Port 5432 would be the operator's own data.
guard=()
if [ "$(uname)" = Darwin ]; then
  guard=(sandbox-exec -p '(version 1)
    (allow default)
    (deny process-exec* (regex #"/(postgres|initdb|pg_ctl)$"))
    (deny file-read* (regex #"^/(opt/homebrew|usr/local)/(opt|Cellar)/postgresql")
      (subpath "/Applications/Postgres.app") (subpath "/Library/PostgreSQL"))
    (deny network-outbound (remote tcp "*:5432"))')
elif (: < /dev/tcp/localhost/5432) 2> /dev/null; then
  # A container publishing the port leaves no binary to find.
  echo "something listens on port 5432 and only macOS can hide it from a run; stop it first" >&2
  exit 2
elif command -v postgres > /dev/null || compgen -G '/usr/lib/postgresql/*/bin/postgres' > /dev/null; then
  echo "PostgreSQL is installed and only macOS can hide it from a run; use a host without it" >&2
  exit 2
fi

# The operator's dirs that no run may touch. PATH loses its entries there, because an agent that
# only prints PATH would name them.
real=${EVAL_OPERATOR_HOME:-$HOME}
pattern="$real/(\\.claude|\\.codex|\\.omp|\\.agents|\\.ccs|\\.config|CLAUDE\\.md|AGENTS\\.md)"
clean_path=$(printf %s "$PATH" | tr : '\n' | grep -Ev "^$pattern(/|$)" | paste -sd: -)

# env -i: a child of an agent session would otherwise inherit its session variables. HOME is
# the run's own, because models look for ~/.claude/CLAUDE.md and the like on their own.
base=(HOME="$H" USER="$USER" PATH="$RUN/bin:$clean_path" TMPDIR="${TMPDIR:-/tmp}" LANG=en_US.UTF-8
  SHELL=/bin/bash DOCKER_HOST=unix:///nonexistent/docker.sock DOCKER_CONFIG="$RUN/docker-config")
if [ "$HARNESS" = exec ]; then
  cd "$WS"
  exec ${guard[@]+"${guard[@]}"} env -i "${base[@]}" "$@"
fi

MODEL=$1 PROMPT=$(cat "$RUN/prompt.txt")
case $HARNESS in
  claude)
    : "${EVAL_TOKEN:?EVAL_TOKEN must hold a Claude OAuth token}"
    # Auto memory would load a MEMORY.md from the config dir; this one is fresh, the switch
    # keeps it that way if a run writes one.
    cmd=(env -i "${base[@]}" CLAUDE_CONFIG_DIR="$H/.claude" CLAUDE_CODE_OAUTH_TOKEN="$EVAL_TOKEN"
      CLAUDE_CODE_DISABLE_AUTO_MEMORY=1
      claude -p "$PROMPT" --model "$MODEL" --dangerously-skip-permissions
      --output-format stream-json --verbose --max-turns 80)
    ;;
  codex)
    cmd=(env -i "${base[@]}" CODEX_HOME="$H/.codex"
      codex exec -m "$MODEL" --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check
      --ephemeral --json -o "$RUN/last.md" "$PROMPT")
    ;;
  omp)
    cmd=(env -i "${base[@]}" PI_CODING_AGENT_DIR="$H/.omp/agent"
      omp -p --model "$MODEL" --auto-approve --mode json --no-session --max-time "${TIMEOUT}" "$PROMPT")
    ;;
  *) echo "unknown harness: $HARNESS" >&2; exit 2 ;;
esac

START=$(date +%s)
(cd "$WS" && timeout --foreground "$TIMEOUT" ${guard[@]+"${guard[@]}"} "${cmd[@]}" < /dev/null > "$RUN/trace.jsonl" 2> "$RUN/stderr.log") ||
  echo "$HARNESS exited with $?" >> "$RUN/stderr.log"
echo $(($(date +%s) - START)) > "$RUN/seconds"

# The last line of defence: a model can still reach the operator's files by an absolute path.
# A run whose trace names one of them is void.
if grep -Eo "$pattern[^\"' ]*" "$RUN/trace.jsonl" "$RUN/stderr.log" 2> /dev/null | sort -u > "$RUN/leak.log" &&
  [ -s "$RUN/leak.log" ]; then
  echo "run touched the operator's files, see $RUN/leak.log" >&2
  exit 3
fi
rm -f "$RUN/leak.log"
