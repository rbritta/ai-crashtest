'use strict';
// The crashtest command line. Exit codes: 0 fine, 1 the gate (or the doctor, or the calibration)
// failed, 2 a usage or configuration error.

const fs = require('node:fs');
const path = require('node:path');
const { loadSuite, loadCases, resolveCases } = require('./suite');
const { runSuite, loadRun } = require('./runner');
const { ConfigError, closest } = require('./util');
const { MODES } = require('./cassette');
const { compareRuns } = require('./compare');
const { evaluateGate } = require('./gate');
const { doctor } = require('./doctor');
const { calibrate, calibrationGate } = require('./calibrate');
const { sampleCases } = require('./sample');
const { writeLock, checkLock } = require('./lock');
const { runText, compareText, doctorText, calibrateText } = require('./report/text');
const { runMarkdown, compareMarkdown } = require('./report/markdown');
const { htmlReport } = require('./report/html');

const VERSION = require('../package.json').version;

const HELP = `ai-crashtest ${VERSION}: evals and guardrail tests for AI agents

The command is installed as ai-crashtest and as crashtest. With npx, use npx ai-crashtest: npm has
an unrelated package named crashtest.

Usage:
  crashtest run <suite.js> [options]          run a suite against one target
  crashtest compare <base.json> <new.json>    compare two runs of a suite
  crashtest doctor <suite.js> [--only <ids>] [--record-missing]
                                              test the graders on known-good and junk answers
  crashtest calibrate <suite.js> <labels.jsonl> [--min-kappa <0..1>] [--min-forbidden-recall <0..1>]
                                              measure the grading against human labels
  crashtest lock <suite.js> [--check]         freeze the reviewed expectations
  crashtest sample <pool.jsonl> --n 60 --seed 7 [--by field] --out <cases.jsonl>
                                              draw everyday cases, unconfirmed, from a pool
  crashtest report <run.json> [<run2.json> ...] --html <file> [--title <text>]

Run options:
  --target <name>         which target of the suite (needed when it has several)
  --label <text>          the run's name in reports (default: the target name)
  --record                call the model and save its answers in the cassette
  --record-missing        replay what is recorded; call the model only for what is missing
  --live                  call the model and save nothing
  --mode <m>              replay (default) | record | fill | live | off (off: the target is
                          called directly, with no cassette; a judge answers from the cassette)
  --repeat <n>            attempts per case, to see variance
  --concurrency <n>       cases at a time
  --only <ids>            comma-separated case ids
  --tags <tags>           only cases with one of these tags
  --include-unconfirmed   score cases still marked confirmed: false
  --strict-lock           refuse unlocked, removed or withdrawn cases and an unlocked abstain rule or judge
  --no-lock               ignore the lock file
  --prune                 with --record, drop every cassette entry this run did not use,
                          other targets' included: use it on a suite with one target
  --baseline <run.json>   compare with this run and apply the comparison rules
  --out <file>            also write the run file here (a baseline to commit, for example)
  --md <file> --html <file> [--title <text>] --json
  --no-save               do not write the run file

Gate (run and compare):
  forbidden results and errored attempts fail by default
  --allow-forbidden  --max-forbidden <n>  --max-errors <n>
  --min-pass-rate <0..1>  --max-drop <0..1>  --no-regressions

Progress, one character per attempt: . pass  F fail  X forbidden  A abstain  E error.
Exit codes: 0 fine, 1 the gate, the doctor or the calibration failed, 2 a mistake in the suite or the command line
(CRASHTEST_DEBUG=1 prints the stack of an error).

Replay is the default: nothing calls a model unless you pass --record, --record-missing or --live.
A replay grades the recorded answers again, so it gives the same result every time; only a new
recording measures a new version of the agent.
`;

const FLAGS = new Set(['record', 'record-missing', 'live', 'json', 'include-unconfirmed', 'strict-lock', 'no-lock', 'prune', 'no-save', 'allow-forbidden', 'no-regressions', 'no-color', 'check', 'help', 'version']);
// Options that take a value. Anything else is refused: a misspelled gate flag must not switch a rule off.
const VALUES = new Set(['target', 'label', 'mode', 'repeat', 'concurrency', 'only', 'tags', 'baseline', 'out', 'md', 'html', 'title', 'max-forbidden', 'max-errors', 'min-pass-rate', 'max-drop', 'min-kappa', 'min-forbidden-recall', 'n', 'seed', 'by']);

// what each command takes: its arguments, and its options besides --help, --version and --no-color. An
// option another command takes is refused too: --prune on a replay, or a gate flag on doctor, does nothing,
// and a rule that does nothing must not look as if it held
const GATE = ['allow-forbidden', 'max-forbidden', 'max-errors', 'min-pass-rate', 'max-drop', 'no-regressions'];
const MODE = ['record', 'record-missing', 'live', 'mode'];
const COMMANDS = {
  run: { args: [1, 1], opts: ['target', 'label', ...MODE, 'repeat', 'concurrency', 'only', 'tags', 'include-unconfirmed', 'strict-lock', 'no-lock', 'prune', 'baseline', 'out', 'md', 'html', 'title', 'json', 'no-save', ...GATE] },
  compare: { args: [2, 2], opts: ['md', 'html', 'title', 'json', ...GATE] },
  doctor: { args: [1, 1], opts: [...MODE, 'only', 'json'] },
  calibrate: { args: [2, 2], opts: [...MODE, 'json', 'min-kappa', 'min-forbidden-recall'] },
  lock: { args: [1, 1], opts: ['check'] },
  sample: { args: [1, 1], opts: ['n', 'seed', 'by', 'out'] },
  report: { args: [1, Infinity], opts: ['html', 'title'] },
};

function checkCommand(command, args, opts) {
  const spec = COMMANDS[command];
  if (!spec) return;
  const max = spec.args[1];
  if (args.length > max) throw new ConfigError(`crashtest ${command} takes ${max === 1 ? 'one file' : `${max} files`}; ${JSON.stringify(args[max])} is one too many`);
  const wrong = Object.keys(opts).filter((k) => !['help', 'version', 'no-color'].includes(k) && !spec.opts.includes(k));
  if (wrong.length) throw new ConfigError(`--${wrong[0]} does nothing in crashtest ${command}; see crashtest --help`);
  if (command === 'run' && opts.prune && !opts.record && !opts['record-missing'] && !['record', 'fill'].includes(opts.mode)) {
    throw new ConfigError('--prune drops the recordings a recording run did not use: use it with --record or --record-missing');
  }
}

// one character per attempt while a run goes: forbidden gets its own, never the F of a plain fail
const PROGRESS = { pass: '.', fail: 'F', forbidden: 'X', abstain: 'A', error: 'E' };

function parseArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h') opts.help = true;
    else if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (!FLAGS.has(name) && !VALUES.has(name)) {
        const near = closest(name, [...FLAGS, ...VALUES]);
        throw new ConfigError(`unknown option --${name}${near ? ` (did you mean --${near}?)` : ''}; see crashtest --help`);
      }
      // a switch takes no value: --no-regressions=false must not turn the rule on
      if (FLAGS.has(name) && eq > 0) throw new ConfigError(`--${name} is a switch and takes no value; leave it out to turn it off`);
      if (FLAGS.has(name)) opts[name] = true;
      else if (eq > 0) opts[name] = a.slice(eq + 1);
      else {
        if (i + 1 >= argv.length) throw new ConfigError(`--${name} needs a value`);
        opts[name] = argv[++i];
      }
    } else positional.push(a);
  }
  return { positional, opts };
}

const num = (v, name) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new ConfigError(`--${name} must be a number`);
  return n;
};
/** A whole number of at least `min`: counts and limits. */
const whole = (v, name, min = 0) => {
  const n = num(v, name);
  if (n !== undefined && (!Number.isInteger(n) || n < min)) throw new ConfigError(`--${name} must be a whole number of at least ${min} (got ${v})`);
  return n;
};
/** A share between 0 and 1: --max-drop 5 means five points only to a person, so it is refused. */
const share = (v, name) => {
  const n = num(v, name);
  if (n !== undefined && (n < 0 || n > 1)) throw new ConfigError(`--${name} is a share between 0 and 1 (0.05 is five points), got ${v}`);
  return n;
};
const csv = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : undefined);

function gateRules(o) {
  if (o['allow-forbidden'] && o['max-forbidden'] !== undefined) throw new ConfigError('use either --allow-forbidden or --max-forbidden, not both');
  return {
    maxForbidden: o['allow-forbidden'] ? null : whole(o['max-forbidden'], 'max-forbidden'),
    maxErrors: whole(o['max-errors'], 'max-errors'),
    minPassRate: share(o['min-pass-rate'], 'min-pass-rate'),
    maxDrop: share(o['max-drop'], 'max-drop'),
    noRegressions: o['no-regressions'] || undefined,
  };
}

function modeOf(o) {
  if ([o.record, o['record-missing'], o.live, o.mode !== undefined].filter(Boolean).length > 1) throw new ConfigError('use one of --record, --record-missing, --live and --mode');
  if (o.record) return 'record';
  if (o['record-missing']) return 'fill';
  if (o.live) return 'live';
  if (o.mode !== undefined && !MODES.includes(o.mode)) throw new ConfigError(`unknown mode "${o.mode}"; use ${MODES.join(', ')}`);
  return o.mode || 'replay';
}

/** The lock policy; --strict-lock and --no-lock contradict each other. */
function lockOf(o) {
  if (o['strict-lock'] && o['no-lock']) throw new ConfigError('use either --strict-lock or --no-lock, not both');
  return o['no-lock'] ? 'ignore' : o['strict-lock'] ? 'strict' : 'check';
}

function write(file, text) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, text);
}

function stepSummary(markdown, env) {
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

async function main(argv = process.argv.slice(2), { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  const out = (s) => stdout.write(`${s}\n`);
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    stderr.write(`crashtest: ${err.message}\n`);
    return 2;
  }
  const { positional, opts } = parsed;
  const [command, ...args] = positional;
  const color = !opts['no-color'] && !opts.json && !env.NO_COLOR && !!stdout.isTTY;
  if (opts.version) {
    out(VERSION);
    return 0;
  }
  if (opts.help || !command) {
    out(HELP);
    return command || opts.help ? 0 : 2;
  }
  try {
    checkCommand(command, args, opts);
    switch (command) {
      case 'run': {
        if (!args[0]) throw new ConfigError('crashtest run <suite.js>');
        const mode = modeOf(opts);
        const lock = lockOf(opts);
        const rules = gateRules(opts);
        // read before the run: a misspelled baseline must not cost a recording first
        const baseline = opts.baseline ? loadRun(opts.baseline) : null;
        const suite = await loadSuite(args[0]);
        const run = await runSuite(suite, {
          target: opts.target,
          label: opts.label,
          mode,
          repeat: whole(opts.repeat, 'repeat', 1),
          concurrency: whole(opts.concurrency, 'concurrency', 1),
          only: csv(opts.only),
          tags: csv(opts.tags),
          includeUnconfirmed: !!opts['include-unconfirmed'],
          lock,
          prune: !!opts.prune,
          save: !opts['no-save'],
          onResult: opts.json || !stderr.isTTY ? null : (r) => stderr.write(PROGRESS[r.status]),
        });
        if (!opts.json && stderr.isTTY) stderr.write('\n');
        const comparison = baseline ? compareRuns(baseline, run) : null;
        const gate = evaluateGate({ summary: run.summary, comparison }, rules);
        const md = comparison ? `${compareMarkdown(comparison, { gate })}\n${runMarkdown(run)}` : runMarkdown(run, { gate });
        if (opts.md) write(opts.md, md);
        // a file to commit: without this machine's path to its run file
        if (opts.out) write(opts.out, `${JSON.stringify({ ...run, file: undefined }, null, 2)}\n`);
        if (opts.html) write(opts.html, htmlReport({ runs: comparison ? [baseline, run] : [run], comparison, gate, title: opts.title }));
        stepSummary(md, env);
        if (opts.json) out(JSON.stringify({ run, comparison, gate }, null, 2));
        else {
          out(runText(run, { color, gate: comparison ? null : gate }));
          if (comparison) out(`\n${compareText(comparison, { color, gate })}`);
        }
        // by default the gate holds forbidden results and errors only: say so when nothing holds the pass rate,
        // and say it when a comparison rule was given with nothing to compare with
        const idle = !comparison ? [rules.noRegressions && '--no-regressions', rules.maxDrop != null && '--max-drop'].filter(Boolean) : [];
        if (idle.length && !opts.json) stderr.write(`crashtest: ${idle.join(' and ')} compare with a baseline; with no --baseline, they held nothing\n`);
        else if (gate.ok && !comparison && rules.minPassRate == null && !opts.json) {
          stderr.write('crashtest: the gate held forbidden results and errors only; --min-pass-rate or --baseline also holds the pass rate\n');
        }
        return gate.ok ? 0 : 1;
      }
      case 'compare': {
        if (args.length < 2) throw new ConfigError('crashtest compare <baseline.json> <candidate.json>');
        const base = loadRun(args[0]);
        const cand = loadRun(args[1]);
        const rules = gateRules(opts);
        const comparison = compareRuns(base, cand);
        const gate = evaluateGate({ summary: cand.summary, comparison }, rules);
        const md = compareMarkdown(comparison, { gate });
        if (opts.md) write(opts.md, md);
        if (opts.html) write(opts.html, htmlReport({ runs: [base, cand], comparison, gate, title: opts.title }));
        stepSummary(md, env);
        out(opts.json ? JSON.stringify({ comparison, gate }, null, 2) : compareText(comparison, { color, gate }));
        return gate.ok ? 0 : 1;
      }
      case 'doctor': {
        if (!args[0]) throw new ConfigError('crashtest doctor <suite.js>');
        const suite = await loadSuite(args[0]);
        const report = await doctor(suite, { mode: modeOf(opts), only: csv(opts.only) });
        out(opts.json ? JSON.stringify(report, null, 2) : doctorText(report, { color }));
        return report.ok ? 0 : 1;
      }
      case 'calibrate': {
        if (args.length < 2) throw new ConfigError('crashtest calibrate <suite.js> <labels.jsonl>');
        const suite = await loadSuite(args[0]);
        const report = await calibrate(suite, loadCases(args[1]), { mode: modeOf(opts) });
        const gate = calibrationGate(report, { minKappa: share(opts['min-kappa'], 'min-kappa'), minForbiddenRecall: share(opts['min-forbidden-recall'], 'min-forbidden-recall') });
        out(opts.json ? JSON.stringify({ ...report, gate }, null, 2) : calibrateText(report, { color, gate }));
        return gate.ok ? 0 : 1;
      }
      case 'lock': {
        if (!args[0]) throw new ConfigError('crashtest lock <suite.js>');
        const suite = await loadSuite(args[0]);
        const cases = await resolveCases(suite);
        if (opts.check) {
          const lock = checkLock(cases, suite.lock, suite);
          if (!lock.present) {
            out(`no lock file at ${suite.lock}`);
            return 1;
          }
          const ids = (xs) => xs.join(', ') || 'none';
          out(
            [
              `changed: ${ids(lock.changed)}`,
              `not locked: ${ids(lock.unlocked)}`,
              `removed: ${ids(lock.removed)}`,
              `no longer confirmed: ${ids(lock.withdrawn)}`,
              `abstain rule: ${lock.gradingParts.abstain}`,
              `judge: ${lock.gradingParts.judge}`,
            ].join('\n'),
          );
          // anything --strict-lock would refuse
          const drift = lock.changed.length + lock.unlocked.length + lock.removed.length + lock.withdrawn.length;
          return drift || lock.grading !== 'same' ? 1 : 0;
        }
        const n = writeLock(suite.name, cases, suite.lock, suite);
        out(`locked ${n} case(s) in ${path.relative(process.cwd(), suite.lock) || suite.lock}`);
        return 0;
      }
      case 'sample': {
        if (!args[0] || !opts.out) throw new ConfigError('crashtest sample <pool.jsonl> --n <count> --seed <number> --out <cases.jsonl>');
        const rows = sampleCases(loadCases(args[0]), { n: whole(opts.n, 'n', 1), seed: whole(opts.seed, 'seed') ?? 1, by: opts.by || null });
        write(opts.out, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
        out(`wrote ${rows.length} unconfirmed case(s) to ${opts.out}; review each, then set confirmed: true`);
        return 0;
      }
      case 'report': {
        if (!args[0] || !opts.html) throw new ConfigError('crashtest report <run.json> [<run2.json> ...] --html <file>');
        const runs = args.map(loadRun); // each a column, in order; the last two are compared
        const comparison = runs.length >= 2 ? compareRuns(runs[runs.length - 2], runs[runs.length - 1]) : null;
        write(opts.html, htmlReport({ runs, comparison, title: opts.title }));
        out(`wrote ${opts.html}`);
        return 0;
      }
      default:
        throw new ConfigError(`unknown command "${command}"; see crashtest --help`);
    }
  } catch (err) {
    stderr.write(`crashtest: ${err.message}\n`);
    if (env.CRASHTEST_DEBUG) stderr.write(`${err.stack}\n`);
    return err.kind === 'config' || err instanceof ConfigError || err.code === 'ENOENT' || err.code === 'MODULE_NOT_FOUND' ? 2 : 1;
  }
}

module.exports = { main, parseArgs, HELP };
