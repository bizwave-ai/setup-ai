#!/usr/bin/env node
/**
 * Protect Secrets - PreToolUse Hook for Read|Edit|Write|Bash|Grep and Codex's apply_patch
 * Prevents reading, modifying, or exfiltrating sensitive files.
 * Logs to: ~/.claude/hooks-logs/
 *
 * SAFETY_LEVEL: 'critical' | 'high' | 'strict'
 *   critical - SSH keys, AWS creds, .env files only
 *   high     - + secrets files, env dumps, exfiltration attempts
 *   strict   - + database configs, any config that might contain secrets
 *
 * Setup in .claude/settings.json:
 * {
 *   "hooks": {
 *     "PreToolUse": [{
 *       "matcher": "Read|Edit|Write|Bash|Grep",
 *       "hooks": [{ "type": "command", "command": "node /path/to/protect-secrets.js" }]
 *     }]
 *   }
 * }
 */

// `require` covers Node versions without getBuiltinModule; the fallback covers ES module projects.
const load = typeof require === 'function' ? require : process.getBuiltinModule;
const fs = load('fs');
const path = load('path');

const SAFETY_LEVEL = 'high';

// Files explicitly safe to access (templates, examples)
const ALLOWLIST = [
  /\.env\.example$/i, /\.env\.sample$/i, /\.env\.template$/i,
  /\.env\.schema$/i, /\.env\.defaults$/i, /env\.example$/i, /example\.env$/i,
];

// Sensitive file patterns for every tool that names a path
const SENSITIVE_FILES = [
  // CRITICAL
  { level: 'critical', id: 'env-file',           regex: /(?:^|\/)\.env(?:\.[^/]*)?$/,                    reason: '.env file contains secrets' },
  { level: 'critical', id: 'envrc',              regex: /(?:^|\/)\.envrc$/,                              reason: '.envrc (direnv) contains secrets' },
  { level: 'critical', id: 'ssh-private-key',    regex: /(?:^|\/)\.ssh\/id_[^/]+$/,                      reason: 'SSH private key' },
  { level: 'critical', id: 'ssh-private-key-2',  regex: /(?:^|\/)(id_rsa|id_ed25519|id_ecdsa|id_dsa)$/,  reason: 'SSH private key' },
  { level: 'critical', id: 'ssh-authorized',     regex: /(?:^|\/)\.ssh\/authorized_keys$/,               reason: 'SSH authorized_keys' },
  { level: 'critical', id: 'aws-credentials',    regex: /(?:^|\/)\.aws\/credentials$/,                   reason: 'AWS credentials file' },
  { level: 'critical', id: 'aws-config',         regex: /(?:^|\/)\.aws\/config$/,                        reason: 'AWS config may contain secrets' },
  { level: 'critical', id: 'kube-config',        regex: /(?:^|\/)\.kube\/config$/,                       reason: 'Kubernetes config contains credentials' },
  { level: 'critical', id: 'pem-key',            regex: /\.pem$/i,                                       reason: 'PEM key file' },
  { level: 'critical', id: 'key-file',           regex: /\.key$/i,                                       reason: 'Key file' },
  { level: 'critical', id: 'p12-key',            regex: /\.(p12|pfx)$/i,                                 reason: 'PKCS12 key file' },
  { level: 'critical', id: 'shell-secrets',      regex: /(?:^|\/)secrets?\.(sh|zsh|bash)$/i,             reason: 'Shell secrets file exports plaintext tokens' },

  // HIGH
  { level: 'high', id: 'credentials-json',       regex: /(?:^|\/)credentials\.json$/i,                   reason: 'Credentials file' },
  { level: 'high', id: 'secrets-file',           regex: /(?:^|\/)(secrets?|credentials?)\.(json|ya?ml|toml)$/i, reason: 'Secrets configuration file' },
  { level: 'high', id: 'service-account',        regex: /service[_-]?account.*\.json$/i,                 reason: 'GCP service account key' },
  { level: 'high', id: 'gcloud-creds',           regex: /(?:^|\/)\.config\/gcloud\/.*(credentials|tokens)/i, reason: 'GCloud credentials' },
  { level: 'high', id: 'azure-creds',            regex: /(?:^|\/)\.azure\/(credentials|accessTokens)/i,  reason: 'Azure credentials' },
  { level: 'high', id: 'docker-config',          regex: /(?:^|\/)\.docker\/config\.json$/,               reason: 'Docker config may contain registry auth' },
  { level: 'high', id: 'netrc',                  regex: /(?:^|\/)\.netrc$/,                              reason: '.netrc contains credentials' },
  { level: 'high', id: 'npmrc',                  regex: /(?:^|\/)\.npmrc$/,                              reason: '.npmrc may contain auth tokens' },
  { level: 'high', id: 'pypirc',                 regex: /(?:^|\/)\.pypirc$/,                             reason: '.pypirc contains PyPI credentials' },
  { level: 'high', id: 'gem-creds',              regex: /(?:^|\/)\.gem\/credentials$/,                   reason: 'RubyGems credentials' },
  { level: 'high', id: 'vault-token',            regex: /(?:^|\/)(\.vault-token|vault-token)$/,          reason: 'Vault token file' },
  { level: 'high', id: 'keystore',               regex: /\.(keystore|jks)$/i,                            reason: 'Java keystore' },
  { level: 'high', id: 'htpasswd',               regex: /(?:^|\/)\.?htpasswd$/,                          reason: 'htpasswd contains hashed passwords' },
  { level: 'high', id: 'pgpass',                 regex: /(?:^|\/)\.pgpass$/,                             reason: 'PostgreSQL password file' },
  { level: 'high', id: 'my-cnf',                 regex: /(?:^|\/)\.my\.cnf$/,                            reason: 'MySQL config may contain password' },

  // STRICT
  { level: 'strict', id: 'database-config',      regex: /(?:^|\/)(?:config\/)?database\.(json|ya?ml)$/i, reason: 'Database config may contain passwords' },
  { level: 'strict', id: 'ssh-known-hosts',      regex: /(?:^|\/)\.ssh\/known_hosts$/,                   reason: 'SSH known_hosts reveals infrastructure' },
  { level: 'strict', id: 'gitconfig',            regex: /(?:^|\/)\.gitconfig$/,                          reason: '.gitconfig may contain credentials' },
  { level: 'strict', id: 'curlrc',               regex: /(?:^|\/)\.curlrc$/,                             reason: '.curlrc may contain auth' },
];

// Bash patterns that expose or exfiltrate secrets
const BASH_PATTERNS = [
  // CRITICAL
  { level: 'critical', id: 'cat-env',            regex: /\b(cat|less|head|tail|more|bat|view)\s+[^|;]*\.env\b/i,           reason: 'Reading .env file exposes secrets' },
  { level: 'critical', id: 'cat-ssh-key',        regex: /\b(cat|less|head|tail|more|bat)\s+[^|;]*(id_rsa|id_ed25519|id_ecdsa|id_dsa|\.pem|\.key)\b/i, reason: 'Reading private key' },
  // Any command naming the file is blocked, not just readers: grep, sed, awk, cp or source would all expose it.
  { level: 'critical', id: 'shell-secrets-cmd',  regex: /\bsecrets?\.(sh|zsh|bash)\b/i,                                    reason: 'Command touches the shell secrets file' },
  { level: 'critical', id: 'cat-aws-creds',      regex: /\b(cat|less|head|tail|more)\s+[^|;]*\.aws\/credentials/i,         reason: 'Reading AWS credentials' },

  // HIGH - Environment exposure
  { level: 'high', id: 'env-dump',               regex: /\bprintenv\b|(?:^|[;&|]\s*)env\s*(?:$|[;&|])/,                    reason: 'Environment dump may expose secrets' },
  { level: 'high', id: 'echo-secret-var',        regex: /\becho\b[^;|&]*\$\{?[A-Za-z_]*(?:SECRET|KEY|TOKEN|PASSWORD|PASSW|CREDENTIAL|API_KEY|AUTH|PRIVATE)[A-Za-z_]*\}?/i, reason: 'Echoing secret variable' },
  { level: 'high', id: 'printf-secret-var',      regex: /\bprintf\b[^;|&]*\$\{?[A-Za-z_]*(?:SECRET|KEY|TOKEN|PASSWORD|CREDENTIAL|API_KEY|AUTH|PRIVATE)[A-Za-z_]*\}?/i, reason: 'Printing secret variable' },
  { level: 'high', id: 'cat-secrets-file',       regex: /\b(cat|less|head|tail|more)\s+[^|;]*(credentials?|secrets?)\.(json|ya?ml|toml)/i, reason: 'Reading secrets file' },
  { level: 'high', id: 'cat-netrc',              regex: /\b(cat|less|head|tail|more)\s+[^|;]*\.netrc/i,                    reason: 'Reading .netrc credentials' },
  { level: 'high', id: 'source-env',             regex: /\bsource\s+[^|;]*\.env\b|(?:^|[;&|]\s*)\.\s+[^|;]*\.env\b|^\.\s+[^|;]*\.env\b/i, reason: 'Sourcing .env loads secrets' },
  { level: 'high', id: 'export-cat-env',         regex: /export\s+.*\$\(cat\s+[^)]*\.env/i,                                reason: 'Exporting secrets from .env' },

  // HIGH - Exfiltration
  { level: 'high', id: 'curl-upload-env',        regex: /\bcurl\b[^;|&]*(-d\s*@|-F\s*[^=]+=@|--data[^=]*=@)[^;|&]*(\.env|credentials|secrets|id_rsa|\.pem|\.key)/i, reason: 'Uploading secrets via curl' },
  { level: 'high', id: 'curl-post-secrets',      regex: /\bcurl\b[^;|&]*-X\s*POST[^;|&]*[^;|&]*(\.env|credentials|secrets)/i, reason: 'POSTing secrets via curl' },
  { level: 'high', id: 'wget-post-secrets',      regex: /\bwget\b[^;|&]*--post-file[^;|&]*(\.env|credentials|secrets)/i,  reason: 'POSTing secrets via wget' },
  { level: 'high', id: 'scp-secrets',            regex: /\bscp\b[^;|&]*(\.env|credentials|secrets|id_rsa|\.pem|\.key)[^;|&]+:/i, reason: 'Copying secrets via scp' },
  { level: 'high', id: 'rsync-secrets',          regex: /\brsync\b[^;|&]*(\.env|credentials|secrets|id_rsa)[^;|&]+:/i,    reason: 'Syncing secrets via rsync' },
  { level: 'high', id: 'nc-secrets',             regex: /\bnc\b[^;|&]*<[^;|&]*(\.env|credentials|secrets|id_rsa)/i,       reason: 'Exfiltrating secrets via netcat' },

  // HIGH - Copy/move/delete secrets
  { level: 'high', id: 'cp-env',                 regex: /\bcp\b[^;|&]*\.env\b/i,                                           reason: 'Copying .env file' },
  { level: 'high', id: 'cp-ssh-key',             regex: /\bcp\b[^;|&]*(id_rsa|id_ed25519|\.pem|\.key)\b/i,                 reason: 'Copying private key' },
  { level: 'high', id: 'mv-env',                 regex: /\bmv\b[^;|&]*\.env\b/i,                                           reason: 'Moving .env file' },
  { level: 'high', id: 'rm-ssh-key',             regex: /\brm\b[^;|&]*(id_rsa|id_ed25519|id_ecdsa|authorized_keys)/i,     reason: 'Deleting SSH key' },
  { level: 'high', id: 'rm-env',                 regex: /\brm\b.*\.env\b/i,                                                 reason: 'Deleting .env file' },
  { level: 'high', id: 'rm-aws-creds',           regex: /\brm\b[^;|&]*\.aws\/credentials/i,                                reason: 'Deleting AWS credentials' },
  { level: 'high', id: 'truncate-secrets',       regex: /\btruncate\b.*\.(env|pem|key)\b|(?:^|[;&|]\s*)>\s*\.env\b/i,      reason: 'Truncating secrets file' },

  // HIGH - Process environ
  { level: 'high', id: 'proc-environ',           regex: /\/proc\/[^/]*\/environ/,                                          reason: 'Reading process environment' },
  { level: 'high', id: 'xargs-cat-env',          regex: /\.env\b[^;&\n]*\|\s*xargs\b[^;&|\n]*\b(cat|less|head|tail|more)\b|\bxargs\b[^;&|\n]*\b(cat|less|head|tail|more)\b[^;&|\n]*\.env\b/i, reason: 'Reading .env via xargs' },
  { level: 'high', id: 'find-exec-cat-env',      regex: /\bfind\b[^;&|\n]*\.env\b[^;&|\n]*-exec(?:dir)?\b/i,                reason: 'Finding and reading .env files' },
  { level: 'high', id: 'xargs-cat',              regex: /\bxargs\b[^;&|\n]*\b(cat|less|head|tail|more)\b/i,                 reason: 'Reading found files via xargs' },
  { level: 'high', id: 'find-exec-cat',          regex: /\bfind\b[^;&|\n]*-exec(?:dir)?\s+(cat|less|head|tail|more)\b/i,    reason: 'Reading found files via find -exec' },

  // STRICT
  { level: 'strict', id: 'grep-password',        regex: /\bgrep\b[^|;]*(-r|--recursive)[^|;]*(password|secret|api.?key|token|credential)/i, reason: 'Grep for secrets may expose them' },
  { level: 'strict', id: 'base64-secrets',       regex: /\bbase64\b[^|;]*(\.env|credentials|secrets|id_rsa|\.pem)/i,       reason: 'Base64 encoding secrets' },
];

// setup-ai writes the user's service-account wrappers around `op` (such as `opa`) to this file.
const OP_FUNCTIONS = path.join(process.env.XDG_CONFIG_HOME || path.join(process.env.HOME || '', '.config'), 'setup-ai', 'op-functions.sh');

function opCommandPattern() {
  const names = new Set(['op']);
  try {
    for (const match of fs.readFileSync(OP_FUNCTIONS, 'utf8').matchAll(/^function ([a-z][a-z0-9_]*) \{$/gm)) {
      names.add(match[1]);
    }
  } catch { /* No global wrappers. */ }
  for (const name of projectCommandNames()) names.add(name);
  return `(?:${[...names].join('|')})`;
}

function projectCommandNames() {
  return projectCommandFiles().flatMap(readCommandNames);
}

function projectCommandFiles() {
  const files = new Set();
  // Project hooks live at <root>/.<agent>/hooks, independently of the tool's cwd.
  if (process.argv[1]) files.add(projectCommandFile(path.resolve(path.dirname(process.argv[1]), '../..')));
  // Global hooks find the project from where the agent runs.
  for (const start of [workingDir(), process.env.CLAUDE_PROJECT_DIR]) {
    if (!start) continue;
    let dir = path.resolve(start);
    while (path.dirname(dir) !== dir) {
      files.add(projectCommandFile(dir));
      dir = path.dirname(dir);
    }
  }
  return [...files];
}

function workingDir() {
  try {
    return process.cwd();
  } catch {
    return undefined; // The directory was deleted; a crash here would let the command run.
  }
}

function projectCommandFile(root) {
  return path.join(root, '.agents', '1password-commands.json');
}

function readCommandNames(file) {
  try {
    const commands = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(commands)) return [];
    return commands.filter((name) => typeof name === 'string' && /^[a-z][a-z0-9_]*$/.test(name));
  } catch {
    return []; // No project wrappers.
  }
}

const OP_COMMAND_PATTERN = opCommandPattern();
// Global flags may sit between a CLI and its subcommand: `op --account a read`, `kubectl -n x get`.
const GLOBAL_FLAGS = /(?:\s+--?[\w-]+(?:[=\s](?!-)[^\s;&|]+)?)*/.source;
// A 1Password value may only land in a shell variable. Redirections are no guard:
// zsh's MULTIOS tees `op read … 2>&1 >/dev/null | head` to both /dev/null and the
// pipe, which printed a token on 2026-11-23.
const OP_SECRET = new RegExp(`\\b${OP_COMMAND_PATTERN}${GLOBAL_FLAGS}\\s+(?:read|inject|item${GLOBAL_FLAGS}\\s+get|document${GLOBAL_FLAGS}\\s+get)\\b`, 'g');
const CAPTURED_IN_VARIABLE = /[A-Za-z_][A-Za-z0-9_]*=\$\(\s*$/;
// `op item get --format json` prints concealed values even without --reveal, so only a final
// jq stage that keeps non-secret metadata may follow it: label, type and id of the fields, or
// the item's own title, category, id and vault.
const FIELD_KEY = '(?:label|type|id)';
const FIELD_METADATA = String.raw`\.fields\[\]\s*(?:\|\s*\{\s*${FIELD_KEY}(?:\s*,\s*${FIELD_KEY})*\s*\}|\.${FIELD_KEY})`;
const ITEM_KEY = '(?:title|category|id|vault)';
const ITEM_ENTRY = String.raw`(?:${ITEM_KEY}|vault\s*:\s*\.vault\.name)`;
const ITEM_METADATA = String.raw`(?:\{\s*${ITEM_ENTRY}(?:\s*,\s*${ITEM_ENTRY})*\s*\}|\.(?:${ITEM_KEY}|vault\.name))`;
const METADATA_ONLY_JQ = new RegExp(`(?:[^|;&>]|\\b2>\\s*\\/dev\\/null)*\\|\\s*jq\\s+(?:-[a-z]+\\s+)*'(?:${FIELD_METADATA}|${ITEM_METADATA})'\\s*(?:$|[;&])`);
const OP_METADATA_LOOKUP = new RegExp(`^${OP_COMMAND_PATTERN}${GLOBAL_FLAGS}\\s+item${GLOBAL_FLAGS}\\s+get\\b${METADATA_ONLY_JQ.source}`);

function substitutionBody(cmd, start) {
  let depth = 1;
  for (let i = start; i < cmd.length; i++) {
    if (cmd[i] === '(') depth++;
    else if (cmd[i] === ')' && --depth === 0) return cmd.slice(start, i);
  }
  return cmd.slice(start);
}

function checkOnePassword(cmd) {
  const deny = (id, reason) => ({ blocked: true, pattern: { level: 'critical', id, reason } });
  if (new RegExp(`\\b${OP_COMMAND_PATTERN}${GLOBAL_FLAGS}\\s+run\\b[^;&|]*--no-masking`).test(cmd)) {
    return deny('op-run-unmasked', '`op run --no-masking` prints secrets; drop the flag');
  }
  for (const m of cmd.matchAll(OP_SECRET)) {
    const before = cmd.slice(0, m.index);
    const after = cmd.slice(m.index);
    const isMetadataLookup = OP_METADATA_LOOKUP.test(after);
    if (isMetadataLookup) continue;
    if (!CAPTURED_IN_VARIABLE.test(before)) {
      return deny('op-output', 'A 1Password value may only be captured as VAR=$(op … 2>/dev/null); never print, pipe or redirect it');
    }
    const body = substitutionBody(cmd, before.length);
    if (/[|>]|2>&1|&>/.test(body.replace(/2>\s*\/dev\/null/g, ''))) {
      return deny('op-output', 'Inside $(op …) allow only `2>/dev/null`: pipes and other redirections can leak the value');
    }
  }
  return { blocked: false, pattern: null };
}

// Secret-store reads follow the 1Password rule, except that `| jq` may pick one key out of a
// JSON blob inside the substitution. A bare `gcloud secrets versions access` run to probe for
// auth errors printed a whole env blob through the same MULTIOS tee.
const STORE_SECRET = new RegExp([
  `\\bgcloud${GLOBAL_FLAGS}\\s+secrets\\s+versions\\s+access\\b`,
  `\\bkubectl${GLOBAL_FLAGS}\\s+get\\s+secrets?\\b[^;&|]*(?:-o|--output)[=\\s]*(?:json|ya?ml|jsonpath|go-template)`,
  `\\baws${GLOBAL_FLAGS}\\s+secretsmanager\\s+get-secret-value\\b`,
  `\\bvault${GLOBAL_FLAGS}\\s+(?:kv${GLOBAL_FLAGS}\\s+get|read)\\b`,
].join('|'), 'g');
// `jq` builtins such as `stderr` and `debug` print the whole input past the substitution.
const KEY_PATH_JQ = /^\s*jq\s+-r\s+'\.[A-Za-z_]\w*(?:\.[A-Za-z_]\w*|\["[^"']*"\])*'\s*$/;

function checkSecretStore(cmd) {
  const deny = reason => ({ blocked: true, pattern: { level: 'critical', id: 'secret-store-output', reason } });
  for (const m of cmd.matchAll(STORE_SECRET)) {
    const before = cmd.slice(0, m.index);
    if (!CAPTURED_IN_VARIABLE.test(before)) {
      return deny('A secret-store value may only be captured as VAR=$(… 2>/dev/null [| jq -r \'.KEY\']); never print, pipe or redirect it, not even to probe for errors');
    }
    const body = substitutionBody(cmd, before.length).replace(/2>\s*\/dev\/null/g, '');
    const redirectsOutput = />|\btee\b/.test(body);
    const pipesOnlyToJq = body.split('|').slice(1).every(stage => KEY_PATH_JQ.test(stage));
    if (redirectsOutput || !pipesOnlyToJq) {
      return deny('Inside $(… secret read …) allow only `2>/dev/null` and one `| jq -r \'.KEY\'`');
    }
  }
  return { blocked: false, pattern: null };
}

const LEVELS = { critical: 1, high: 2, strict: 3 };
const EMOJIS = { critical: '🔐', high: '🛡️', strict: '⚠️' };
const LOG_DIR = path.join(process.env.HOME, '.claude', 'hooks-logs');

function log(data) {
  try {
    if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
    const file = path.join(LOG_DIR, `${new Date().toISOString().slice(0, 10)}.jsonl`);
    fs.appendFileSync(file, JSON.stringify({ ts: new Date().toISOString(), hook: 'protect-secrets', ...data }) + '\n');
  } catch {}
}

function isAllowlisted(filePath) {
  return filePath && ALLOWLIST.some(p => p.test(filePath));
}

function checkFilePath(filePath, safetyLevel = SAFETY_LEVEL) {
  if (!filePath || isAllowlisted(filePath)) return { blocked: false, pattern: null };
  const threshold = LEVELS[safetyLevel] || 2;
  for (const p of SENSITIVE_FILES) {
    if (LEVELS[p.level] <= threshold && p.regex.test(filePath)) {
      return { blocked: true, pattern: p };
    }
  }
  return { blocked: false, pattern: null };
}

// ripgrep searches a hidden directory it is pointed at, so a Grep rooted in one reads the keys inside.
const SECRET_DIRS = {
  level: 'critical', id: 'secret-dir',
  regex: /(?:^|\/)(?:\.ssh|\.aws|\.kube|\.config\/gcloud|\.azure|\.docker)(?:\/|$)/,
  reason: 'Directory holds credentials',
};

function checkSearchTarget(searchPath, safetyLevel) {
  if (searchPath && SECRET_DIRS.regex.test(searchPath)) return { blocked: true, pattern: SECRET_DIRS };
  return checkFilePath(searchPath, safetyLevel);
}

// A glob such as `.env*` or `**/*.{pem,key}` names the files it will search; with braces expanded and
// wildcards stripped, the file rules can match it. A negated glob excludes files, so it never blocks.
function checkGrepGlob(glob, safetyLevel) {
  if (!glob || glob.startsWith('!')) return { blocked: false, pattern: null };
  for (const alternative of expandBraces(glob)) {
    const result = checkSearchTarget(alternative.replace(/\*\*\/|\*/g, ''), safetyLevel);
    if (result.blocked) return result;
  }
  return { blocked: false, pattern: null };
}

function expandBraces(glob) {
  const match = glob.match(/^(.*?)\{([^{}]*)\}(.*)$/);
  if (!match) return [glob];
  const [, before, options, after] = match;
  return options.split(',').flatMap((option) => expandBraces(before + option + after));
}

function checkBashCommand(cmd, safetyLevel = SAFETY_LEVEL) {
  if (!cmd) return { blocked: false, pattern: null };
  const op = checkOnePassword(cmd);
  if (op.blocked) return op;
  const store = checkSecretStore(cmd);
  if (store.blocked) return store;
  for (const allow of ALLOWLIST) {
    if (allow.test(cmd)) return { blocked: false, pattern: null };
  }
  const threshold = LEVELS[safetyLevel] || 2;
  for (const p of BASH_PATTERNS) {
    if (LEVELS[p.level] <= threshold && p.regex.test(cmd)) {
      return { blocked: true, pattern: p };
    }
  }
  return { blocked: false, pattern: null };
}

function check(toolName, toolInput, safetyLevel = SAFETY_LEVEL) {
  if (['Read', 'Edit', 'Write'].includes(toolName)) {
    return checkFilePath(toolInput?.file_path, safetyLevel);
  }
  if (toolName === 'apply_patch') {
    for (const match of (toolInput?.command ?? '').matchAll(/^\s*\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm)) {
      const result = checkFilePath(match[1].trim(), safetyLevel);
      if (result.blocked) return result;
    }
  }
  if (toolName === 'Bash') {
    return checkBashCommand(toolInput?.command, safetyLevel);
  }
  if (toolName === 'Grep') {
    const byPath = checkSearchTarget(toolInput?.path, safetyLevel);
    if (byPath.blocked) return byPath;
    return checkGrepGlob(toolInput?.glob, safetyLevel);
  }
  return { blocked: false, pattern: null };
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  try {
    const data = JSON.parse(input);
    const { tool_name, tool_input, session_id, cwd, permission_mode } = data;

    if (!['Read', 'Edit', 'Write', 'Bash', 'Grep', 'apply_patch'].includes(tool_name)) {
      return console.log('{}');
    }

    const result = check(tool_name, tool_input);

    if (result.blocked) {
      const p = result.pattern;
      const target = tool_name === 'apply_patch' ? 'patch' : tool_input?.file_path || tool_input?.command?.slice(0, 100) || tool_input?.path || tool_input?.glob;
      log({ level: 'BLOCKED', id: p.id, priority: p.level, tool: tool_name, target, session_id, cwd, permission_mode });

      const action = { apply_patch: 'modify', Read: 'read', Edit: 'modify', Write: 'write to', Bash: 'execute', Grep: 'search' }[tool_name];
      return console.log(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `${EMOJIS[p.level]} [${p.id}] Cannot ${action}: ${p.reason}`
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
  module.exports = {
    SENSITIVE_FILES, BASH_PATTERNS, ALLOWLIST, LEVELS, SAFETY_LEVEL,
    check, checkFilePath, checkBashCommand, isAllowlisted,
  };
}
