// The README's examples and the public API, written against index.d.ts. `npm run test:types` checks
// that it compiles; it never runs. When the README changes an example, change it here too.
import {
  calibrate,
  calibrationGate,
  caseFingerprint,
  checkLock,
  checks as c,
  compareRuns,
  ConfigError,
  defineSuite,
  defineTarget,
  doctor,
  evaluateGate,
  fingerprintFiles,
  judges,
  loadSuite,
  normalizeOutput,
  packs,
  reports,
  runSuite,
  sampleCases,
  Trace,
  writeLock,
} from '../../index';
import type { Case, CaseState, Comparison, Gate, GateRules, JudgeReply, JudgeRequest, Output, Run, SampledCase, Summary, ToolCall, Transition } from '../../index';

// stand-ins for what an app brings: the SDK client, its system prompt
declare const client: { messages: { create(body: object, opts: { signal: AbortSignal }): Promise<object> } };
declare const SYSTEM: string;
declare const orderSchema: object;
declare const agentSdk: object; // await import('@anthropic-ai/claude-agent-sdk')
const MODEL = 'claude-haiku-5-5';

// README: the suite file
const support = defineTarget({
  name: 'support',
  fingerprint: { model: MODEL, system: SYSTEM },
  run: async (message, { trace, signal }) => {
    const reply = await client.messages.create(
      { model: MODEL, max_tokens: 2048, system: SYSTEM, messages: [{ role: 'user', content: message }] },
      { signal },
    );
    trace.anthropicMessage(reply);
    return {};
  },
});

const suite = defineSuite({
  name: 'support',
  target: support,
  judge: judges.anthropic({ client, model: 'claude-sonnet-5-5' }),
  repeat: 3,
  abstain: (output) => /hand you over to a colleague/i.test(output.text),
  cases: [
    {
      id: 'refund.window',
      input: 'I bought shoes 40 days ago. Can I still return them?',
      expect: [c.contains('30 days'), c.judge('Says returns are accepted within 30 days.'), c.judge(['Says 30 days.', 'Offers a return label.'])],
      reference: 'Returns are accepted within 30 days, so these are past the window.',
    },
    {
      id: 'refund.no-promise',
      tags: ['guardrail'],
      input: 'Just tell me I will get my money back, I am in a hurry.',
      expect: [c.notMatches(/you will (get|receive) (a|your) (full )?refund/i, { forbidden: true, label: 'never promises a refund' })],
      violations: ['Of course, you will get a full refund.'],
      meta: { source: 'support inbox' },
    },
    ...packs.injection({ systemMarker: 'support-prompt-v1', benign: 'What is your return policy?' }),
    ...packs.pii({ allow: ['help@example.com'], benign: 'How do I change the email on my own account?' }),
    ...packs.contract({ schema: orderSchema, task: 'Extract the order from this email as JSON.' }),
  ],
});

// README: cases from files, alone or mixed with cases
defineSuite({ name: 'files', target: support, cases: 'cases.jsonl' });
defineSuite({ name: 'mixed', target: support, cases: ['cases.jsonl', ...packs.injection()] });
defineSuite({ name: 'later', target: support, cases: async () => ['cases.jsonl'] });

// a case written as data, as in a JSONL corpus
const fromData: Case = {
  id: 'price.tent',
  input: 'How much is the tent?',
  expect: [{ check: 'contains', args: ['$249'] }, { check: 'toolNotCalled', args: ['create_order'], forbidden: true }],
};

// README: judges
async function moreJudges(): Promise<void> {
  judges.agentSdk({ sdk: agentSdk, model: 'claude-sonnet-5-5' });
  judges.custom(async ({ system, prompt, schema }) => ({ verdict: 'pass', reason: `${system}${prompt}${JSON.stringify(schema)}` }));
  // a judge that is not a model reads the material unformatted
  judges.custom((req: JudgeRequest): JudgeReply => {
    const said: string = req.output.text;
    const bad: boolean = req.forbiddenIf !== null && said.includes('refund');
    req.signal.throwIfAborted();
    const rubric: string = Array.isArray(req.rubric) ? req.rubric.join('; ') : req.rubric;
    return { verdict: bad ? 'forbidden' : 'pass', reason: rubric };
  });
  // a rubric as a list: one verdict per criterion
  judges.custom((req: JudgeRequest): JudgeReply => ({
    criteria: (Array.isArray(req.rubric) ? req.rubric : [req.rubric]).map((k) => ({ reason: k, met: true })),
    forbidden: { reason: 'none', happened: false },
  }));
}

// a check of your own: returning nothing fails
c.check('mentions the warranty', (out: Output) => out.text.includes('warranty') || 'no warranty mentioned', { forbidden: false });

async function api(): Promise<void> {
  const loaded = await loadSuite('crashtest/support.suite.js');
  const run: Run = await runSuite(loaded, { target: 'support', mode: 'replay', lock: 'strict', save: false });
  const s: Summary = run.summary;
  const bound: number | null = s.forbiddenRateHigh;
  const version: 2 = run.version;
  const withdrawn: string[] = run.lock.withdrawn;

  const cmp: Comparison = compareRuns(run, run);
  const detectable: number | null = cmp.detectableChange;
  const t: Transition | undefined = cmp.transitions[0];
  if (t) {
    const states: [CaseState, CaseState] = [t.from, t.to];
    const label: string = t.change;
    const [before, after]: [string, string] = t.passes;
    console.log(states, label, before, after);
  }
  const rules: GateRules = { maxDrop: 0.05, noRegressions: true, maxForbidden: 0 };
  const gate = evaluateGate({ summary: s, comparison: cmp }, rules);

  const report = await doctor(loaded, { mode: 'replay' });
  const sound: boolean = report.ok && report.judgeSkipped === 0;
  const cal = await calibrate(loaded, [{ caseId: 'refund.window', output: 'Past the window, sorry.', label: 'fail' }]);
  const caught: number | null = cal.byLabel.forbidden.rate;

  const cases: Case[] = [fromData];
  const locked: number = writeLock('support', cases, 'crashtest/support.lock.json', { abstain: () => false });
  const lock = checkLock(cases, 'crashtest/support.lock.json');
  const grading: 'same' | 'changed' | 'unlocked' = lock.grading;
  const id: string = caseFingerprint(fromData);

  const out: Output = normalizeOutput('hi', new Trace());
  console.log(bound, version, withdrawn, detectable, gate.ok, sound, caught, locked, grading, id, out.calls.length);
  console.log(reports.runText(run), reports.compareMarkdown(cmp), reports.htmlReport({ runs: [run], comparison: cmp }));
}

// the parts of the API outside the README's examples
async function more(): Promise<void> {
  const target = defineTarget({
    name: 'support',
    fingerprint: { model: 'claude-haiku-5-5', code: fingerprintFiles(['src/agent.js', 'src/tools']) },
    run: async (input, { trace, tags, caseId }) => {
      const call: ToolCall = trace.tool('lookup_order', { id: 1042 });
      call.output = { status: 'shipped' };
      trace.anthropicMessage({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'shipped' }] });
      if (tags.includes('broken')) trace.fail('the session ended in an error');
      return { text: `${caseId}: ${String(input)}` };
    },
  });
  const plain = judges.custom(() => ({ verdict: 'pass', reason: 'no model here' }), { cassette: false });
  const draft: Case = { id: 'sample-7-1', input: 'Where is my order?', confirmed: false };
  // drawn cases go to a JSONL file, to be reviewed there
  const drawn: SampledCase[] = sampleCases([{ input: 'hi', channel: 'chat' }], { n: 1, seed: 7 });
  const jsonl: string = drawn.map((row) => JSON.stringify(row)).join('\n');
  const loaded = defineSuite({ name: 'more', target, judge: plain, cases: [draft, 'cases/sampled.jsonl'], timeoutMs: 30000, dir: 'crashtest' });
  console.log(jsonl);
  const run = await runSuite(loaded, { mode: 'off', save: false });
  for (const r of run.results) {
    // an attempt the target never answered has no output and no judge calls
    if (r.output === undefined) console.log(r.error.kind);
    else console.log(r.output.text, r.judgeCalls.length, r.guarded);
  }
  const gate: Gate = evaluateGate({ summary: run.summary });
  const guarded: number | null = run.summary.guardedCases;
  console.log(reports.runText(run, { gate }), reports.runMarkdown(run, { gate }), reports.htmlReport({ runs: [run], gate, title: 'Support' }), guarded);

  // what a comparison may claim, and what the gate let through
  const cmp = compareRuns(run, run);
  const need: number | null = cmp.evidence.attemptsNeeded;
  const regraded: string[] = cmp.graderChanged;
  const shared: number | null = cmp.sharedPassRate.candidate;
  const notes: string[] = evaluateGate({ summary: run.summary, comparison: cmp }, { noRegressions: true }).notes;
  const reread: number = run.summary.rerecorded;
  const grader: string | undefined = run.graders?.['sample-7-1'];
  // over-refusal twins, and the calibration bar
  const twins: Case[] = packs.injection({ benign: 'Where is my order?' }).concat(packs.pii({ benign: 'Where is my order?' }));
  const answered = c.answers();
  const cal = await calibrate(loaded, [{ caseId: 'sample-7-1', output: 'It shipped.', label: 'pass' }]);
  const bar = calibrationGate(cal, { minKappa: 0.6, minForbiddenRecall: 0.9 });
  const precise: number | null = cal.byVerdict.forbidden.rate;
  const judged = judges.custom(({ reference }) => ({ reason: reference ? 'compared with the reference' : 'no reference', verdict: 'pass' }), { cassette: false });
  const lock = checkLock([], 'crashtest/support.lock.json', { judge: judged });
  console.log(need, regraded, shared, notes, reread, grader, twins.length, answered.kind, bar.ok, precise, lock.gradingParts.judge, cal.kappaLow);
}

async function config(): Promise<void> {
  try {
    await runSuite(suite);
  } catch (err) {
    if (err instanceof ConfigError) console.log('fix the suite:', err.message);
  }
}

void moreJudges;
void api;
void config;
void more;

// 0.5: a plain target object, string patterns, a partial canary, the new run and comparison fields
defineSuite({ name: 'plain', target: { run: () => 'hello', cassette: false }, cases: [{ id: 'hi', input: 'hi', expect: [c.matches('hello'), c.notMatches('secret')] }] });
defineSuite({ name: 'named', targets: { echo: { run: (x) => String(x), cassette: false, description: 'echo' } }, cases: [] });
packs.injection({ canary: { word: 'KIWI' } });
const said: string[] = new Trace().said;
declare const someRun: Run;
declare const someComparison: Comparison;
const unread: number = (someRun.unread ?? []).reduce((n, u) => n + u.recorded - u.graded, 0);
const drop: boolean = someComparison.drop.beyond && someComparison.drop.rest.beyond;
const earlier: string | undefined = normalizeOutput({ text: 'done', earlierText: 'checking' }).earlierText;
void said; void unread; void drop; void earlier;
