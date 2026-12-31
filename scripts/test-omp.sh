#!/usr/bin/env bash
# Run the interactive setup from this checkout in a fresh home and project.
set -eu
umask 077
repo=$(cd "$(dirname "$0")/.." && pwd -P)
root=$(mktemp -d "${TMPDIR:-/tmp}/setup-omp.XXXXXXXX")
root=$(cd "$root" && pwd -P)
trap 'printf "\nTest directory: %s\n" "$root"' EXIT
printf 'Test directory: %s\n' "$root"
mkdir -p "$root"/{home,project,tmp}
printf '%s\n' 'session.log can contain private answers. Use synthetic data only.'
fixtures=0
tool_path="$root/home/.local/bin:$PATH"
if [[ ${1:-} == --fixtures ]]; then
  shift
  fixtures=1
  tool_path="$root/bin"
  mkdir -p "$tool_path"
  ln -s "$(command -v node)" "$tool_path/node"
  for cli in claude codex omp agent-browser pnpm zg; do
    cp "$repo/scripts/fixture-cli.sh" "$tool_path/$cli"
    chmod +x "$tool_path/$cli"
  done
  echo 'Offline fixtures. External tools are simulated.'
else
  echo 'Real tools from PATH. Temporary HOME does not isolate system changes.'
  for cli in node claude codex omp pnpm agent-browser zg; do
    printf '%s  %s\n' "$cli" "$(command -v "$cli" || echo '—')"
  done
fi
cd "$root/project"
# Keep the real terminal attached. Piping stdout to tee disables the wizard.
run=(env -i HOME="$root/home" TMPDIR="$root/tmp" PATH="$tool_path" SETUP_AI_FIXTURES="$fixtures"
     SETUP_AI_LANG="${SETUP_AI_LANG:-}" LC_MESSAGES="${LC_ALL:-${LC_MESSAGES:-}}" TERM="${TERM:-xterm-256color}" LANG="${LANG:-en_US.UTF-8}" SHELL="${SHELL:-/bin/bash}"
     PI_CODING_AGENT_DIR="$root/home/.omp/agent" npm_config_prefix="$root/home/.local"
     node "$repo/src/cli.ts" --agents omp "$@")
case $(uname -s) in
  Darwin) script -q "$root/session.log" "${run[@]}" ;;
  Linux) export SHELL=/bin/bash
         printf -v command_line '%q ' "${run[@]}"
         script -qec "$command_line" "$root/session.log" ;;
  *) echo 'Requires macOS or Linux with util-linux script.' >&2; exit 1 ;;
esac
