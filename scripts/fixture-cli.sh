#!/bin/bash
# Offline fixture for scripts/test-omp.sh. Never record arguments, stdin or credentials.
set -eu
name=${0##*/}
# Fail closed if a CLI received the fake value anywhere except its stdin.
sentinel='fc-fixture-''secret-769'
if [[ $* == *"$sentinel"* || $(export -p) == *"$sentinel"* ]]; then
  : > "$HOME/.fixture-leak"
  exit 1
fi
case "$name $*" in
  'opp item get '*' --fields type=concealed --format json --reveal')
    printf '.\n' >> "$HOME/.fixture-reads"
    if [[ $3 == abcdefghijklmnopqrstuvwxyz ]]; then : > "$HOME/.fixture-retry"; fi
    printf '{"type":"CONCEALED","value":"%s"}\n' "$sentinel" ;;
  'opp read op://'*)
    printf '.\n' >> "$HOME/.fixture-reads"
    case "$2" in
      op://fixture/firecrawl/denied) echo 'Authorization denied' >&2; exit 1 ;;
      op://fixture/firecrawl/empty) exit 0 ;;
      op://fixture/firecrawl/retry) : > "$HOME/.fixture-retry" ;;
    esac
    printf '%s\n' "$sentinel" ;;
  'claude --version') echo '2.1.358 (fixture)' ;;
  'claude auth status'*) echo '{"loggedIn":false}'; exit 1 ;;
  'claude -p'*) exit 1 ;;
  'claude plugin '*'list --json') echo '[]' ;;
  'claude mcp add-json'*|'claude mcp remove'*)
    if [[ $2 == add-json && $5 == firecrawl && -f $HOME/.fixture-retry && ! -f $HOME/.fixture-failed ]]; then
      : > "$HOME/.fixture-failed"
      echo 'Firecrawl registration failed once' >&2
      exit 1
    fi
    node --input-type=module -e '
      import fs from "node:fs";
      import path from "node:path";
      const file = path.join(process.env.CLAUDE_CONFIG_DIR || process.env.HOME, ".claude.json");
      const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
      data.mcpServers ??= {};
      const [action,name] = process.argv.slice(1);
      if(action === "remove") delete data.mcpServers[name];
      else data.mcpServers[name] = JSON.parse(fs.readFileSync(0, "utf8"));
      fs.writeFileSync(file, JSON.stringify(data));
    ' "$2" "$5" ;;
  'codex plugin marketplace list --json') echo '{"marketplaces":[]}' ;;
  'omp plugin list --json') echo '{"marketplace":[]}' ;;
  'agent-browser --version') echo 'agent-browser fixture' ;;
  'agent-browser doctor'*) echo '{"checks":[{"id":"launch.elapsed","status":"pass"}]}' ;;
  'pnpm dlx skills'*)
    base=$PWD
    agent=.agents
    while (( $# )); do
      case "$1" in
        -g) base=$HOME ;;
        -a) shift; if [[ $1 == claude-code ]]; then agent=.claude; fi ;;
        -s) shift; skill=$1 ;;
      esac
      shift
    done
    [[ ${skill:-} =~ ^[a-zA-Z0-9_-]+$ ]] || exit 1
    if [[ $base == "$PWD" ]]; then printf '{"version":1,"skills":{}}\n' >skills-lock.json; fi
    /bin/mkdir -p "$base/$agent/skills/$skill"
    printf '# Fixture\n' >"$base/$agent/skills/$skill/SKILL.md"
    ;;
  'zg --version') echo 'zg fixture' ;;
  'claude plugin '*|'codex plugin '*|'omp plugin '*|'agent-browser install'*|'zg --config '*) ;;
  *) echo "Unsupported $name fixture operation" >&2; exit 1 ;;
esac
