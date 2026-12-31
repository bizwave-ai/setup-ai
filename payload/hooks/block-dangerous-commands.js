#!/usr/bin/env node
/**
 * Block Dangerous Commands - PreToolUse Hook for Bash
 * Blocks dangerous patterns before execution. Logs to: ~/.claude/hooks-logs/
 *
 * SAFETY_LEVEL: 'critical' | 'high' | 'strict'
 *   critical - Only catastrophic: rm -rf ~, dd to disk, fork bombs
 *   high     - + risky: force push main, secrets exposure, git reset --hard
 *   strict   - + cautionary: any force push, sudo rm, docker prune
 *
 * Setup in .claude/settings.json:
 * {
 *   "hooks": {
 *     "PreToolUse": [{
 *       "matcher": "Bash",
 *       "hooks": [{ "type": "command", "command": "node /path/to/block-dangerous-commands.js" }]
 *     }]
 *   }
 * }
 */

// `require` covers Node versions without getBuiltinModule; the fallback covers ES module projects.
const load = typeof require === 'function' ? require : process.getBuiltinModule;
const fs = load('fs');
const path = load('path');

const SAFETY_LEVEL = 'high';
const RM = /(?:^\s*|[;&|(`\n{!]\s*|\b(?:then|do|else|sudo|xargs|command|exec|nohup|time|timeout|nice|env|doas|eval)\s+|\b(?:ba|z)?sh\s+-\w*c\s+["']\s*)(?:(?:-|\d|[A-Za-z_]\w*=)\S*\s+)*(?:\S*\/|\\)?["']?rm["']?/.source;
const RM_ARGS = RM + /\s+([^\s;&|<>]+\s+)*/.source;

const PATTERNS = [
  // CRITICAL - Catastrophic, unrecoverable
  // RM: `rm` only in command position, so `docker run --rm …` never matches; its arguments
  // stay inside one command, so a later `< /dev/null` or `| /usr/bin/grep` is not a target.
  { level: 'critical', id: 'rm-home',          regex: new RegExp(RM_ARGS + /["']?~\/?["']?(\s|$|[;&|])/.source),                     reason: 'rm targeting home directory' },
  { level: 'critical', id: 'rm-home-var',      regex: new RegExp(RM_ARGS + /["']?\$HOME["']?(\s|$|[;&|])/.source),                   reason: 'rm targeting $HOME' },
  { level: 'critical', id: 'rm-home-trailing', regex: new RegExp(RM_ARGS + /[^\s;&|]+\s+["']?(~\/?|\$HOME)["']?(\s*$|[;&|])/.source),  reason: 'rm with trailing ~/ or $HOME' },
  { level: 'critical', id: 'rm-root',          regex: new RegExp(RM_ARGS + /\/(\*|\s|$|[;&|])/.source),                              reason: 'rm targeting root filesystem' },
  // /var/folders is the per-user macOS temp dir that mktemp uses.
  { level: 'critical', id: 'rm-system',        regex: new RegExp(RM_ARGS + /\/(etc|usr|var(?!\/folders)|bin|sbin|lib|boot|dev|proc|sys)(\/|\s|$)/.source), reason: 'rm targeting system directory' },
  { level: 'critical', id: 'rm-cwd',           regex: new RegExp(RM_ARGS + /(\.\/?|\*|\.\/\*)(\s|$|[;&|])/.source),                  reason: 'rm deleting current directory contents' },
  { level: 'critical', id: 'dd-disk',          regex: /\bdd\b.+of=\/dev\/(sd[a-z]|nvme|hd[a-z]|vd[a-z]|xvd[a-z])/,         reason: 'dd writing to disk device' },
  { level: 'critical', id: 'mkfs',             regex: /\bmkfs(\.\w+)?\s+\/dev\/(sd[a-z]|nvme|hd[a-z]|vd[a-z])/,            reason: 'mkfs formatting disk' },
  { level: 'critical', id: 'fork-bomb',        regex: /:\(\)\s*\{.*:\s*\|\s*:.*&/,                                         reason: 'fork bomb detected' },

  // HIGH - Significant risk, data loss, security
  { level: 'high', id: 'curl-pipe-sh',   regex: /\b(curl|wget)\b.+\|\s*(ba)?sh\b/,                                        reason: 'piping URL to shell (RCE risk)' },
  { level: 'high', id: 'git-force-main', regex: /\bgit\s+push\b(?!.+--force-with-lease).+(--force|-f)\b.+\b(main|master)\b/, reason: 'force push to main/master' },
  { level: 'high', id: 'git-reset-hard', regex: /(^|[;&|\n])\s*git\s+reset\s+--hard/,                                      reason: 'git reset --hard loses uncommitted work' },
  { level: 'high', id: 'git-clean-f',    regex: /\bgit\s+clean\s+(-\w*f|-f)/,                                             reason: 'git clean -f deletes untracked files' },
  { level: 'high', id: 'chmod-777',      regex: /\bchmod\b.+\b777\b/,                                                     reason: 'chmod 777 is a security risk' },
  { level: 'high', id: 'cat-env',        regex: /\b(cat|less|head|tail|more)\s+\.env\b/,                                  reason: 'reading .env file exposes secrets' },
  // verb must be in command position (segment start / after wrapper), and the sensitive
  // token must sit in that verb's own segment ([^|;&\n]*) — otherwise `node test-cat-x.js`
  // or `cat settings.json | jq '.key'` false-positive on argument substrings
  // A Markdown note that only names a secrets file (e.g. a memory runbook) holds no secret.
  { level: 'high', id: 'cat-secrets',    regex: /(^|[;&|(`]\s*|\b(?:sudo|xargs|command|nohup|time|env)\s+)(cat|less|head|tail|more)\s+[^|;&\n]*(credentials|secrets?|\.pem\b|\.key\b|id_rsa|id_ed25519)(?![\w.-]*\.mdx?\b)/im, reason: 'reading secrets file' },
  { level: 'high', id: 'env-dump',       regex: /\b(printenv|^env)\s*([;&|]|$)/,                                          reason: 'env dump may expose secrets' },
  // One command segment only: `test -n "$X_KEY" && echo set` must pass.
  { level: 'high', id: 'echo-secret',    regex: /\becho\b[^;&|\n]*\$\{?\w*(SECRET|KEY|TOKEN|PASSWORD|API_|PRIVATE)/i,     reason: 'echoing secret variable' },
  { level: 'high', id: 'docker-vol-rm',  regex: /\bdocker\s+volume\s+(rm|prune)/,                                         reason: 'docker volume deletion loses data' },
  { level: 'high', id: 'rm-ssh',         regex: /\brm\b.+\.ssh\/(id_|authorized_keys|known_hosts)/,                       reason: 'deleting SSH keys' },

  // STRICT - Cautionary, context-dependent
  { level: 'strict', id: 'git-force-any',    regex: /\bgit\s+push\b(?!.+--force-with-lease).+(--force|-f)\b/,              reason: 'force push (use --force-with-lease)' },
  { level: 'strict', id: 'git-checkout-dot', regex: /\bgit\s+checkout\s+\./,                                               reason: 'git checkout . discards changes' },
  { level: 'strict', id: 'sudo-rm',          regex: /\bsudo\s+rm\b/,                                                       reason: 'sudo rm has elevated privileges' },
  { level: 'strict', id: 'docker-prune',     regex: /\bdocker\s+(system|image)\s+prune/,                                   reason: 'docker prune removes images' },
  { level: 'strict', id: 'crontab-r',        regex: /\bcrontab\s+-r/,                                                      reason: 'removes all cron jobs' },
];

const LEVELS = { critical: 1, high: 2, strict: 3 };
const EMOJIS = { critical: '🚨', high: '⛔', strict: '⚠️' };
const LOG_DIR = path.join(process.env.HOME, '.claude', 'hooks-logs');

function log(data) {
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    const file = path.join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), ...data }) + '\n');
  } catch {}
}

function checkCommand(cmd, safetyLevel = SAFETY_LEVEL) {
  const threshold = LEVELS[safetyLevel] || 2;
  for (const p of PATTERNS) {
    if (LEVELS[p.level] <= threshold && p.regex.test(cmd)) {
      return { blocked: true, pattern: p };
    }
  }
  return { blocked: false, pattern: null };
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  try {
    const data = JSON.parse(input);
    const { tool_name, tool_input, session_id, cwd, permission_mode } = data;
    if (tool_name !== 'Bash') return console.log('{}');

    const cmd = tool_input?.command || '';
    const result = checkCommand(cmd);

    if (result.blocked) {
      const p = result.pattern;
      log({ level: 'BLOCKED', id: p.id, priority: p.level, cmd, session_id, cwd, permission_mode });
      return console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `${EMOJIS[p.level]} [${p.id}] ${p.reason}`
        }
      }));
    }
    console.log('{}');
  } catch (e) {
    log({ level: 'ERROR', error: e.message });
    console.log('{}');
  }
}

if (typeof require === 'undefined' || require.main === module) {
  main();
} else {
  module.exports = { PATTERNS, LEVELS, SAFETY_LEVEL, checkCommand };
}
