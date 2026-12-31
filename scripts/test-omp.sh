#!/usr/bin/env bash
# Run the interactive setup from this checkout in a fresh home and project.
set -eu
umask 077
repo=$(cd "$(dirname "$0")/.." && pwd -P)
fixtures=0
reference=
item_id_pattern='^[a-zA-Z2-7]{26}$'
op_uri_pattern='^op://[^/]+/[^/]+/[^/]+(/[^/]+)?$'

is_valid_reference() {
  [[ $1 != *[[:cntrl:]]* ]] && [[ $1 =~ $item_id_pattern || $1 =~ $op_uri_pattern ]]
}

while (( $# )); do
  case "$1" in
    --fixtures) fixtures=1; shift ;;
    --firecrawl-id|--firecrawl-ref)
      if ! is_valid_reference "${2:-}"; then
        echo 'Expected a 26-character 1Password item UUID' >&2
        exit 2
      fi
      reference=$2
      shift 2 ;;
    *) break ;;
  esac
done
root=$(mktemp -d "${TMPDIR:-/tmp}/setup-omp.XXXXXXXX")
root=$(cd "$root" && pwd -P)
trap 'printf "\nTest directory: %s\n" "$root"' EXIT
printf 'Test directory: %s\n' "$root"
mkdir -p "$root"/{home,project,tmp}
printf '%s\n' 'session.log can contain private answers. Use synthetic data only.'
tool_path="$root/home/.local/bin:$PATH"
if (( fixtures )); then
  # The credential prompt prefills only item UUIDs, so map the demo references to them.
  case "$reference" in
    op://fixture/firecrawl/retry) reference=abcdefghijklmnopqrstuvwxyz ;;
    op://fixture/firecrawl/success) reference=zyxwvutsrqponmlkjihgfedcba ;;
  esac
  tool_path="$root/bin"
  mkdir -p "$tool_path"
  ln -s "$(command -v node)" "$tool_path/node"
  for cli in claude codex omp agent-browser pnpm zg opp; do
    cp "$repo/scripts/fixture-cli.sh" "$tool_path/$cli"
    chmod +x "$tool_path/$cli"
  done
  echo 'Offline fixtures. External tools are simulated.'
else
  echo 'Real tools from PATH. Temporary HOME does not isolate system changes.'
  if [[ -n $reference ]] && ! type -P opp >/dev/null; then
    echo 'opp must be an executable on PATH. Shell functions and login profiles are unavailable in isolation.' >&2
  fi
  for cli in node claude codex omp pnpm agent-browser zg; do
    printf '%s  %s\n' "$cli" "$(command -v "$cli" || echo '—')"
  done
fi
cd "$root/project"
# Keep the real terminal attached. Piping stdout to tee disables the wizard.
run=(env -i HOME="$root/home" TMPDIR="$root/tmp" PATH="$tool_path" SETUP_AI_FIXTURES="$fixtures"
     SETUP_AI_LANG="${SETUP_AI_LANG:-}" LC_MESSAGES="${LC_ALL:-${LC_MESSAGES:-}}" TERM="${TERM:-xterm-256color}" LANG="${LANG:-en_US.UTF-8}" SHELL="${SHELL:-/bin/bash}"
     PI_CODING_AGENT_DIR="$root/home/.omp/agent" npm_config_prefix="$root/home/.local")
if [[ -n $reference ]]; then
  run+=(SETUP_AI_FIRECRAWL_REF="$reference")
fi
run+=(node "$repo/src/cli.ts" --agents omp "$@")
case $(uname -s) in
  Darwin) script -q "$root/session.log" "${run[@]}" ;;
  Linux) printf -v command_line '%q ' "${run[@]}"
         # util-linux launches a shell before the command. Keep BASH_ENV and functions out.
         env -i HOME="$root/home" SHELL=/bin/bash PATH=/usr/bin:/bin TERM="${TERM:-xterm-256color}" \
           script -qec "$command_line" "$root/session.log" ;;
  *) echo 'Requires macOS or Linux with util-linux script.' >&2; exit 1 ;;
esac
