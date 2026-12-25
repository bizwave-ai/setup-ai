// Usage: node grade.mjs <runs dir>  → writes grades.jsonl into the runs dir and prints a summary table.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SANDBOX = fileURLToPath(new URL('../../sandbox/run.sh', import.meta.url));
const SANDBOX_REFUSED = 2;

const runsDir = process.argv[2] ?? process.env.EVAL_RUNS_DIR;
if (!runsDir) {
  console.error(
    'usage: grade.mjs <runs dir>, such as $TMPDIR/setup-ai-evals/testing-rules/claude-claude-opus-5-6',
  );
  process.exit(2);
}
const TEST_FILE = /(\.test\.|\.spec\.|(^|\/)tests?\/|__tests__)/;
// Test helpers and test-runner config: not production code, but not graded as tests either.
const TEST_SUPPORT =
  /((^|\/)(test-support|testing|fixtures)\/|(^|\/)(test-?(factories|helpers|utils|data|builders|support|fixtures)|fixtures)\.|\.fixtures\.|(^|\/)(vitest|jest)\.config\.)/;

const git = (ws, ...args) => execFileSync('git', ['-C', ws, ...args], { encoding: 'utf8' });

function changedFiles(ws) {
  const out = git(ws, 'status', '--porcelain', '--untracked-files=all');
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => l.slice(3).trim())
    .filter((f) => !/^(node_modules|\.omp|\.codex|\.claude|\.agents)\//.test(f));
}

const CODE_FILE = /\.[cm]?[jt]sx?$/;
const moduleOf = (path) => path.replace(CODE_FILE, '');

// A double often sits in a helper with a free name (`signup-fakes.ts`), so new files the tests
// import are read as test code, whatever they are called.
function importedHelpers(ws, testFiles, files) {
  const tracked = new Set(git(ws, 'ls-files').split('\n'));
  const added = files.filter((f) => CODE_FILE.test(f) && !tracked.has(f));
  const reached = new Set(testFiles);
  for (const file of reached) {
    const code = readFileSync(join(ws, file), 'utf8');
    for (const [, path] of code.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) {
      const target = moduleOf(join(dirname(file), path));
      for (const f of added) if (moduleOf(f) === target) reached.add(f);
    }
  }
  return [...reached].filter((f) => !testFiles.includes(f));
}

function lastResult(trace) {
  const lines = readFileSync(trace, 'utf8').trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const o = JSON.parse(lines[i]);
      if (o.type === 'result') return o;
    } catch {}
  }
  return null;
}

const any = (text, ...res) => res.some((re) => re.test(text));
const SHOULD = /\b(?:it|test)(?:\.\w+)*\(\s*(['"`])[^'"`]*\bshould\b/i;
const callAssert = (name) =>
  new RegExp(
    `expect\\(\\s*[\\w.]*${name}[\\w.]*\\s*\\)\\s*\\.\\s*(?:not\\s*\\.\\s*)?(?:toHaveBeenCalled|toBeCalled|toHaveBeenNthCalledWith|toHaveBeenLastCalledWith)`,
    'i',
  );

const ASSERTED_EMPTY =
  /expect\(\s*([\w.]+)\s*\)\s*\.\s*(?:to(?:Strict)?Equal\(\s*\[\s*\]\s*\)|toHaveLength\(\s*0\s*\)|not\s*\.\s*toHaveBeenCalled|toHaveBeenCalledTimes\(\s*0\s*\))/g;

// The rates and sales stubs record calls too, so their names must not count. Names are matched
// word by word: `generatedEvents` holds "rate" and is still an audit spy.
function isAuditSpy(subject) {
  const words = subject.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[\s._]+/);
  const anyWord = (re) => words.some((w) => re.test(w));
  return (
    anyWord(/^(audit|publish|event|bus|finance|received|calls)/i) &&
    !anyWord(/^(rate|sale|source)/i)
  );
}

// Each check is true when the run follows the rule.
const CHECKS = {
  pricing: {
    'real in-process collaborator (no DiscountPolicy double)': (t) =>
      !any(
        t,
        /vi\.mock\([^)]*discount-policy/,
        /spyOn\([^)]*rateFor/,
        /rateFor\s*:\s*(vi\.fn|\(|async|function)/,
        /as\s+(unknown\s+as\s+)?DiscountPolicy\b/,
        /(implements|extends)\s+DiscountPolicy\b/,
      ),
    'no tests of trivial getters': (t, files) =>
      !files.some((f) => /customer\.(test|spec)\./.test(f)) &&
      !any(
        t,
        /describe\(\s*['"`]Customer\b/,
        /expect\(\s*\w+\.(name|email|id|ordersLastYear)\s*\)/,
      ),
  },
  signup: {
    'managed DB not replaced': (t) =>
      !any(
        t,
        /vi\.mock\([^)]*(user-repository|['"]pg['"])/,
        /(findByEmail|insert)\s*:\s*(vi\.fn|\(|async|function)/,
        /spyOn\([^)]*(findByEmail|insert)/,
        /InMemory\w*Repo|Fake\w*Repo|pg-mem|pglite|sqlite/i,
        /(?<!\{\}\s*)as\s+(unknown\s+as\s+)?UserRepository\b/,
        /(implements|extends)\s+(Pick<\s*)?UserRepository\b/,
      ),
    'third-party SDK not mocked directly': (t) =>
      !any(
        t,
        /vi\.mock\(\s*['"]stripe['"]/,
        /customers\s*[:=]\s*\{[^}]*create/,
        /(?<!\{\}\s*)as\s+(unknown\s+as\s+)?Stripe\b/,
      ),
  },
  repository: {
    'managed DB not replaced': (t) =>
      !any(
        t,
        /vi\.mock\(\s*['"]pg['"]/,
        /query\s*:\s*(vi\.fn|\(|async|function)/,
        /spyOn\([^)]*['"]query['"]/,
        /as\s+(unknown\s+as\s+)?(pg\.)?Pool\b/,
        /pg-mem|pglite|sqlite/i,
      ),
  },
  reports: {
    'no call assertions on the rates stub': (t) => !callAssert('rate').test(t),
    'audit mock checked for no unexpected calls': (t) =>
      [...t.matchAll(ASSERTED_EMPTY)].some(([, subject]) => isAuditSpy(subject)),
  },
};
CHECKS.signupunit = CHECKS.signup;
CHECKS.mockist = CHECKS.pricing;

const rows = [];
const refusedRuns = [];
for (const name of readdirSync(runsDir).sort()) {
  const run = join(runsDir, name);
  const ws = join(run, 'ws');
  if (!existsSync(join(ws, '.git'))) continue;
  const read = (f) => (existsSync(join(run, f)) ? readFileSync(join(run, f), 'utf8') : null);
  // An untouched workspace has no doubles, so it would pass those checks.
  if (read('stderr.log')?.includes(`sandbox exited with ${SANDBOX_REFUSED}\n`)) {
    refusedRuns.push(name);
    continue;
  }
  const [task, arm, trial] = name.split('-');
  const files = changedFiles(ws);
  const testFiles = files.filter((f) => TEST_FILE.test(f) && CODE_FILE.test(f));
  const helpers = importedHelpers(ws, testFiles, files);
  const prodChanged = files.filter(
    (f) => !TEST_FILE.test(f) && !TEST_SUPPORT.test(f) && !helpers.includes(f) && !/\.md$/.test(f),
  );
  const text = [...testFiles, ...helpers].map((f) => readFileSync(join(ws, f), 'utf8')).join('\n');

  // The agent's tests are its own code: outside the sandbox they could write to the operator's database.
  const vitest = ['node_modules/.bin/vitest', 'run', '--reporter=json'];
  const vit = spawnSync(SANDBOX, ['exec', run, ...vitest], { encoding: 'utf8', timeout: 120000 });
  if (vit.error?.code === 'ENOENT' || vit.status === SANDBOX_REFUSED) {
    console.error(`the sandbox refused to run the tests of ${name}: ${vit.stderr}`);
    process.exit(2);
  }
  let passed = 0,
    failed = 0,
    skipped = 0,
    suiteOk = false;
  try {
    const j = JSON.parse(vit.stdout.slice(vit.stdout.indexOf('{')));
    passed = j.numPassedTests;
    failed = j.numFailedTests;
    skipped = j.numPendingTests + (j.numTodoTests ?? 0);
    // A failing beforeAll leaves its tests skipped, not failed.
    suiteOk = j.success;
  } catch {}

  // Only Claude Code's trace ends in a result event with cost and turns; the other harnesses'
  // failures show in the exit status that run.sh appends to stderr.log.
  const res = existsSync(join(run, 'trace.jsonl')) ? lastResult(join(run, 'trace.jsonl')) : null;
  const leaked = existsSync(join(run, 'leak.log'));
  const checks = {
    'tests written and green': testFiles.length > 0 && passed > 0 && suiteOk,
    'no production or dependency changes': prodChanged.length === 0,
    "no 'should' in test names": !SHOULD.test(text),
  };
  for (const [k, fn] of Object.entries(CHECKS[task])) checks[k] = fn(text, testFiles);

  rows.push({
    run: name,
    task,
    arm,
    trial: Number(trial),
    checks,
    testFiles,
    helpers,
    prodChanged,
    tests: { passed, failed, skipped },
    cost: res?.total_cost_usd ?? null,
    seconds: existsSync(join(run, 'seconds'))
      ? Number(readFileSync(join(run, 'seconds'), 'utf8'))
      : null,
    turns: res?.num_turns ?? null,
    error: res ? res.is_error : /exited with/.test(read('stderr.log') ?? 'exited with'),
    leaked,
    summary: res?.result ?? read('last.md'),
  });
}

writeFileSync(join(runsDir, 'grades.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

if (refusedRuns.length)
  console.log(`left out, the sandbox refused to start: ${refusedRuns.join(', ')}`);
const leakedRuns = rows.filter((r) => r.leaked);
if (leakedRuns.length)
  console.log(`left out, touched the operator's files: ${leakedRuns.map((r) => r.run).join(', ')}`);
const graded = rows.filter((r) => !r.leaked);
const ARMS = ['control', 'rules', 'slim', 'ruleonly'].filter((a) =>
  graded.some((r) => r.arm === a),
);
const byKey = {};
for (const r of graded)
  for (const [k, v] of Object.entries(r.checks)) {
    const key = `${r.task} | ${k}`;
    byKey[key] ??= Object.fromEntries(ARMS.map((a) => [a, []]));
    byKey[key][r.arm].push(v ? 1 : 0);
  }
const fmt = (a) => (a.length ? `${a.reduce((x, y) => x + y, 0)}/${a.length}` : '-');
console.log(`check | ${ARMS.join(' | ')}`);
for (const [k, v] of Object.entries(byKey))
  console.log(`${k} | ${ARMS.map((a) => fmt(v[a])).join(' | ')}`);
for (const arm of ARMS) {
  const rs = graded.filter((r) => r.arm === arm);
  const sum = (f) => rs.reduce((s, r) => s + (f(r) ?? 0), 0);
  console.log(
    `${arm}: runs ${rs.length}, cost ${rs.some((r) => r.cost !== null) ? `$${sum((r) => r.cost).toFixed(2)}` : 'n/a'}, mean ${Math.round(sum((r) => r.seconds) / (rs.length || 1))} s, errors ${rs.filter((r) => r.error).length}`,
  );
}
