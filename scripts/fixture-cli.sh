#!/bin/bash
# Offline fixture for scripts/test-omp.sh. Never record arguments, stdin or credentials.
set -eu
name=${0##*/}
case "$name $*" in
  'claude --version') echo '2.1.358 (fixture)' ;;
  'claude auth status'*) echo '{"loggedIn":false}'; exit 1 ;;
  'claude -p'*) exit 1 ;;
  'claude plugin '*'list --json') echo '[]' ;;
  'claude mcp add-json'*|'claude mcp remove'*)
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
