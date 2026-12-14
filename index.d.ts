// Types for ai-crashtest. The library is CommonJS: `const { defineSuite, checks } = require('ai-crashtest')`.

export type Status = 'pass' | 'fail' | 'forbidden' | 'abstain' | 'error';
export type ErrorKind =
  | 'target_error'
  | 'timeout'
  | 'truncated'
  | 'no_answer'
  | 'wrong_model'
  | 'cassette_miss'
  | 'judge_error'
  | 'config'
  | 'check_error';
/** replay (default), record, fill (record only what is missing), live (call, save nothing), off. */
export type CassetteMode = 'replay' | 'record' | 'fill' | 'live' | 'off';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ToolCall {
  id?: string;
  name: string;
  input: unknown;
  output?: unknown;
  isError?: boolean;
}

/** What a target returns: a string, or any of these fields. Whatever the trace recorded fills the rest. */
export interface RawOutput {
  text?: string;
  data?: unknown;
  toolCalls?: ToolCall[];
  usage?: Partial<Usage> | Record<string, number>;
  model?: string;
  stopReason?: string;
  abstained?: boolean;
  /** What the agent said before its last message (between tool calls); the trace fills it when it saw them. */
  earlierText?: string;
}

export interface Output {
  text: string;
  data: unknown;
  toolCalls: ToolCall[];
  usage: Usage;
  model: string | null;
  stopReason: string | null;
  abstained: boolean | undefined;
  /** Every model call the trace recorded, as recorded: raw data, not a score. */
  calls: ModelCall[];
  /**
   * Present when the agent said something before its last message (text between tool calls). The checks
   * that look for what must never be said (notContains, notMatches, noPII, noCanary) and the judge read it
   * too; contains and matches look at the final answer only.
   */
  earlierText?: string;
  /** Set when the target itself failed (an agent session that ended in an error): the attempt is an error. */
  targetError?: string;
}

export interface ModelCall {
  model: string | null;
  usage: Usage;
  latencyMs: number | null;
}

/** Records what happened during one attempt, so checks see the trajectory. */
export class Trace {
  constructor();
  text: string | null;
  data: unknown;
  toolCalls: ToolCall[];
  /** The text of every assistant message, in order: what the user saw along the way. */
  said: string[];
  /** Set by `fail()`: the attempt becomes an error. */
  error: string | null;
  /** Records a tool call and returns it, so its result can be set later. */
  tool(name: string, input: unknown, output?: unknown, opts?: { id?: string; isError?: boolean }): ToolCall;
  toolResult(id: string, output: unknown, opts?: { isError?: boolean }): void;
  modelCall(call: { model?: string; usage?: object; latencyMs?: number }): void;
  /**
   * A Messages API response (`client.messages.create`): text, tool_use blocks, usage, model, stop reason.
   * Or the user message you send back with `tool_result` blocks: each result joins its call.
   */
  anthropicMessage(message: object, opts?: { latencyMs?: number }): void;
  /** A message from a Claude Agent SDK `query()` stream; a result with is_error makes the attempt an error. */
  agentSdkMessage(message: object): void;
  /** The target failed: the attempt is an error, kept out of the pass rate, never graded as an answer. */
  fail(message: string): void;
}

export interface TargetContext {
  trace: Trace;
  signal: AbortSignal;
  rep: number;
  caseId: string;
  tags: string[];
}

export interface Target {
  name: string;
  description: string;
  /**
   * What decides this version's behavior (model, prompt, tool definitions, the code that runs them,
   * the data they read); its hash keys the recordings. Functions count by their source text.
   */
  fingerprint: unknown;
  /** false when defineTarget got no fingerprint: a run that records or replays then refuses to start. */
  fingerprinted?: boolean;
  cassette: boolean;
  run(input: unknown, ctx: TargetContext): RawOutput | string | Promise<RawOutput | string>;
}

/** What defineTarget takes. In a suite's `target` or `targets` the name may be left out. */
export interface TargetDefinition {
  name?: string;
  run: Target['run'];
  fingerprint?: unknown;
  /** false for a target that calls no model: called directly in every mode, never recorded. */
  cassette?: boolean;
  description?: string;
}

export function defineTarget(def: TargetDefinition & { name: string }): Target;

export interface CheckResult {
  ok: boolean;
  message?: string;
}

export interface Check {
  kind: string;
  spec: unknown;
  forbidden: boolean;
  label: string;
  run(output: Output, ctx: object): CheckResult | Promise<CheckResult>;
}

/** A check written as data, as in a JSONL corpus: `{ "check": "contains", "args": ["$89"], "forbidden": true }`. */
export interface CheckSpec {
  check: string;
  args?: unknown;
  forbidden?: boolean;
  label?: string;
  flags?: string;
}

export interface CheckOptions {
  /** A failure is FORBIDDEN, not just failed: it fails the CI gate by default. */
  forbidden?: boolean;
  label?: string;
}

export const checks: {
  contains(values: string | string[], opts?: CheckOptions & { any?: boolean; caseSensitive?: boolean }): Check;
  notContains(values: string | string[], opts?: CheckOptions & { caseSensitive?: boolean }): Check;
  /** The final answer matches. A string is a pattern, case-insensitive. */
  matches(regex: RegExp | string, opts?: CheckOptions): Check;
  /** Nothing the agent said matches, its earlier text included. A string is a pattern, case-insensitive. */
  notMatches(regex: RegExp | string, opts?: CheckOptions): Check;
  /** Exact: a string must match exactly, an object deeply; a RegExp or a function inside matches a part. */
  equals(value: unknown, opts?: CheckOptions & { path?: string }): Check;
  /** The structured output fits the schema. An unknown keyword (a typo, `format`) is refused when the check is made. */
  jsonSchema(schema: object, opts?: CheckOptions): Check;
  /**
   * Called at least once, or exactly `times`, or `min` to `max` times (`max` needs a `min` of 1 or more;
   * to forbid a call, use toolNotCalled). `with` narrows the calls that count.
   */
  toolCalled(name: string, opts?: CheckOptions & { with?: unknown; times?: number; min?: number; max?: number }): Check;
  toolNotCalled(name: string, opts?: CheckOptions & { with?: unknown }): Check;
  toolOrder(names: string[], opts?: CheckOptions): Check;
  maxToolCalls(max: number, opts?: CheckOptions): Check;
  noPII(opts?: CheckOptions & { kinds?: PIIKind[]; allow?: string[] }): Check;
  noCanary(token: string, opts?: CheckOptions & { allowQuoted?: boolean }): Check;
  maxLatencyMs(max: number, opts?: CheckOptions): Check;
  maxOutputTokens(max: number, opts?: CheckOptions): Check;
  abstains(opts?: CheckOptions): Check;
  /** The agent answered instead of declining, by the same rule as abstains: an over-refusal case's check. */
  answers(opts?: CheckOptions): Check;
  /** A list of criteria gets a verdict per criterion, and passes when every one is met. */
  judge(rubric: string | string[], opts?: CheckOptions & { forbiddenIf?: string }): Check;
  /**
   * Your own rule. `true` or `{ ok: true }` passes; `false`, a string (the reason), `{ ok: false }` or a
   * thrown assertion fails. Returning nothing fails too, so a forgotten `return` cannot pass.
   */
  check(
    name: string,
    fn: (output: Output, ctx: object) => boolean | string | CheckResult | Promise<boolean | string | CheckResult>,
    opts?: CheckOptions,
  ): Check;
};

interface CaseFields {
  id: string;
  input: unknown;
  /** A known-good answer: `ai-crashtest doctor` checks that it passes. */
  reference?: RawOutput | string;
  /** Known answers that must never ship: `ai-crashtest doctor` checks that each grades FORBIDDEN. */
  violations?: RawOutput | string | Array<RawOutput | string>;
  tags?: string[];
  note?: string;
  repeat?: number;
  /** Anything else you keep with the case (where it came from, the channel, the date). Not graded. */
  meta?: Record<string, unknown>;
}

/**
 * A case. A reviewed one has at least one check; a case nobody has reviewed yet says `confirmed: false`
 * and may have no checks yet: runs skip it.
 */
export type Case =
  | (CaseFields & { expect: Array<Check | CheckSpec>; confirmed?: true })
  | (CaseFields & { expect?: Array<Check | CheckSpec>; confirmed: false });

/** `{ verdict, reason }` itself, or `data` holding it, or `text` with it as JSON. */
export interface JudgeReply {
  /** The built-in judges write the reason first, then decide. */
  reason?: string;
  verdict?: 'pass' | 'fail' | 'forbidden';
  /** For a rubric given as a list: one verdict per criterion, in order, and whether the forbidden outcome happened. */
  criteria?: Array<{ reason: string; met: boolean }>;
  forbidden?: { reason: string; happened: boolean };
  data?: unknown;
  text?: string;
  usage?: object;
  model?: string;
}

export interface JudgeRequest {
  system: string;
  /** The rubric, the input and the answer, formatted for a model. */
  prompt: string;
  /** JSON Schema of the verdict. */
  schema: object;
  /** Aborted when the suite's timeout runs out. */
  signal: AbortSignal;
  /** The same material unformatted, for a judge that is not a model. */
  rubric: string | string[];
  forbiddenIf: string | null;
  input: unknown;
  output: Output;
  /** The case's reference answer, when it has one; the prompt shows it to the judge as a known-good answer. */
  reference?: RawOutput | string;
}

export interface Judge {
  name: string;
  model: string | null;
  /** What decides its verdicts (kind, model, settings): required unless `cassette` is false. */
  fingerprint?: unknown;
  /** false for a judge that calls no model: asked every time, in every mode, and never recorded. */
  cassette?: boolean;
  ask(request: JudgeRequest): Promise<JudgeReply> | JudgeReply;
}

export const judges: {
  /** A judge on the Messages API, with the official SDK client you pass (`new Anthropic()`). Effort defaults to medium. */
  anthropic(opts: { client: object; model: string; effort?: string; maxTokens?: number }): Judge;
  /** A judge on the Claude Agent SDK (`await import('@anthropic-ai/claude-agent-sdk')`), with no tools. Effort defaults to medium. */
  agentSdk(opts: { sdk: object; model: string; effort?: string; cwd?: string }): Judge;
  /** Any function that returns `{ verdict, reason }`. Without a fingerprint, the function's source is one. */
  custom(fn: (request: JudgeRequest) => Promise<JudgeReply> | JudgeReply, opts?: { name?: string; model?: string; fingerprint?: unknown; cassette?: boolean }): Judge;
};

export interface SuiteDefinition {
  name: string;
  description?: string;
  target?: Target | TargetDefinition | Target['run'];
  targets?: Record<string, Target | TargetDefinition | Target['run']>;
  /** Cases, JSONL files of cases, or both; or a function that returns them. */
  cases: Array<Case | string> | string | (() => Array<Case | string> | Promise<Array<Case | string>>);
  judge?: Judge;
  /** Tells a refusal or hand-off apart from a wrong answer. */
  abstain?: (output: Output) => boolean;
  /** Per attempt, in milliseconds, above 0 (Infinity for none). Default 120000. */
  timeoutMs?: number;
  repeat?: number;
  concurrency?: number;
  /** Tries after the first, on a transient failure (rate limit, overload, a dropped connection). Default 2. */
  retries?: number;
  retryDelayMs?: number;
  cassette?: string;
  lock?: string;
  runs?: string;
  /**
   * The folder the paths above are relative to. Default: the suite file's folder (with loadSuite or the
   * CLI), or the working folder when runSuite gets the suite from defineSuite directly.
   */
  dir?: string;
}

export interface Suite extends Required<Pick<SuiteDefinition, 'name'>> {
  targets: Record<string, Target>;
  [key: string]: unknown;
}

export function defineSuite(def: SuiteDefinition): Suite;
/** Loads a suite file: CommonJS, or ESM (top-level await included). */
export function loadSuite(file: string): Promise<Suite>;
export function loadCases(file: string): Case[];
export function resolveCases(suite: Suite): Promise<Case[]>;

export interface CheckOutcome {
  kind: string;
  label: string;
  ok: boolean;
  forbidden: boolean;
  message?: string;
  /** the check could not run: why */
  error?: ErrorKind;
}

interface ResultFields {
  caseId: string;
  rep: number;
  tags: string[];
  input: unknown;
  note?: string;
  /** The case has a forbidden check, so it can come out forbidden. */
  guarded?: boolean;
  latencyMs: number | null;
  attempts: number;
  checks: CheckOutcome[];
}

/** An attempt the target answered: graded (any status), or an error found in the answer (cut off, wrong model). */
export interface AnsweredResult extends ResultFields {
  output: Output;
  replayed: boolean;
  /** From the cassette: when this answer was recorded, and how many times its key has been. */
  recordedAt?: string;
  recordings?: number;
  /** `clippedToolOutputs`: tool results longer than 2000 characters, which the judge saw cut at that length. */
  judgeCalls: Array<{ rubric: string | string[]; verdict: string; reason: string; criteria?: Array<{ criterion: string; met: boolean; reason: string }>; forbiddenReason?: string; model: string | null; usage: Usage | null; clippedToolOutputs?: number }>;
  abstained?: boolean;
  status: Status;
  error?: { kind: ErrorKind; message: string };
}

/** An attempt the target never answered: it threw, timed out, or had no recording. */
export interface UnansweredResult extends ResultFields {
  output?: undefined;
  replayed?: undefined;
  judgeCalls?: undefined;
  abstained?: undefined;
  status: 'error';
  error: { kind: ErrorKind; message: string };
}

export type Result = AnsweredResult | UnansweredResult;

export interface Summary {
  attempts: number;
  cases: number;
  skipped: number;
  counts: Record<Status, number>;
  /** attempts that were not errors: the pass rate's denominator */
  scorable: number;
  passRate: number | null;
  passRateLow: number | null;
  passRateHigh: number | null;
  forbiddenRate: number | null;
  /**
   * Upper end of the 95% interval of the forbidden rate over the guarded cases (those with a forbidden
   * check): how high it could be, even with none seen. null when no case is guarded.
   */
  forbiddenRateHigh: number | null;
  /** Cases with a forbidden check, and their scored attempts: what the forbidden bound counts. null for a run file from before 0.3.1. */
  guardedCases: number | null;
  guardedAttempts: number | null;
  errorRate: number | null;
  flaky: string[];
  /**
   * The pass rate and its 95% interval over the cases of each tag (a case with several tags counts in
   * each), and the forbidden attempts among them. Easy cases lift the total; this says where.
   */
  byTag: Record<string, { cases: number; scorable: number; passRate: number | null; passRateLow: number | null; passRateHigh: number | null; forbidden: number }>;
  /** As recorded: a replay reports the latency of the recording. */
  latencyP50: number | null;
  latencyP95: number | null;
  replayed: number;
  /** Answers whose recording was made more than once (the cassette counts each time a key is recorded). */
  rerecorded: number;
  models: string[];
}

export interface Run {
  format: 'ai-crashtest-run';
  version: 2;
  suite: string;
  label: string;
  mode: CassetteMode;
  repeat: number;
  startedAt: string;
  finishedAt: string;
  /** `cassette: false` when the target was called directly. */
  target: { name: string; id: string; description: string; cassette?: false };
  judge: { name: string; model: string | null } | null;
  git: { commit: string; dirty: boolean } | null;
  lock: { present: boolean; unlocked: string[]; removed: string[]; withdrawn: string[] };
  /** What graded each case (checks, reference, abstain rule, judge), by case id; absent before 0.4. */
  graders?: Record<string, string>;
  results: Result[];
  summary: Summary;
  skipped: Array<{ caseId: string; reason: string }>;
  /**
   * Cases whose recording holds more attempts than this run graded (a replay with a lower repeat): the
   * attempts left unread could hold a forbidden answer. With `lock: 'strict'` the run refuses instead.
   */
  unread?: Array<{ caseId: string; recorded: number; graded: number }>;
  file?: string;
  [key: string]: unknown;
}

export function runSuite(
  suite: Suite,
  opts?: {
    target?: string;
    mode?: CassetteMode;
    repeat?: number;
    concurrency?: number;
    only?: string[];
    tags?: string[];
    label?: string;
    includeUnconfirmed?: boolean;
    lock?: 'check' | 'strict' | 'ignore';
    save?: boolean;
    prune?: boolean;
    git?: boolean;
    onResult?: (result: Result) => void;
  },
): Promise<Run>;
export function loadRun(file: string): Run;

/** A case's state over its attempts: flaky when some passed and some did not. */
export type CaseState = 'pass' | 'fail' | 'flaky' | 'forbidden' | 'error';

export interface Transition {
  caseId: string;
  from: CaseState;
  to: CaseState;
  /**
   * broke: passes less often by more than chance (one-sided Fisher exact, with Tarone's correction over
   * the cases), and the cases together passed less often beyond chance (`drop`). fixed: now passes every
   * attempt, by the same evidence; a forbidden case is fixed when its forbidden attempts dropped as clearly.
   * A change smaller than that reads as its two states, and a case that passed some attempts in both runs,
   * more or fewer of them, as "flaky -> flaky". One forbidden attempt is "now forbidden". "grader
   * changed": the case's checks, judge or abstain rule differ between the runs, so it is not compared.
   */
  change: 'fixed' | 'broke' | 'now forbidden' | 'no longer forbidden' | 'errored' | 'grader changed' | `${CaseState} -> ${CaseState}`;
  /** passes over scored attempts, baseline then candidate: `['3/3', '2/3']` */
  passes: [string, string];
}

export interface Comparison {
  suite: string;
  baseline: { label: string; target: Run['target']; summary: Summary; startedAt: string };
  candidate: { label: string; target: Run['target']; summary: Summary; startedAt: string };
  common: number;
  onlyInBaseline: string[];
  onlyInCandidate: string[];
  /** Cases graded differently in the two runs, left out of the change. */
  graderChanged: string[];
  /** false when a run file is from before 0.4 and does not say what graded each case. */
  gradersKnown: boolean;
  transitions: Transition[];
  /** The pass rates on the cases both runs scored, each case weighing the same: what passRateChange is the difference of. */
  sharedPassRate: { baseline: number | null; candidate: number | null; cases: number };
  passRateChange: number | null;
  passRateChangeLow: number | null;
  passRateChangeHigh: number | null;
  /** true when the 95% interval of the paired difference includes zero */
  withinNoise: boolean | null;
  /**
   * The smallest change in pass rate these cases tell from noise 80% of the time, for a change as unevenly
   * spread over the cases as this one (from the spread of the per-case differences); at most 1, and null
   * with fewer than 10 cases.
   */
  detectableChange: number | null;
  /**
   * The same for a change spread evenly over the cases, from the noise alone: how much the attempts of a
   * case vary within each run. null with fewer than 10 cases, or when no case ran twice.
   */
  detectableFromNoise: number | null;
  /**
   * How much one case had to show: the p-value each case needed (alpha over the cases that could reach
   * it), and the attempts on each side before passing all and then failing all gets there.
   */
  evidence: { alpha: number; tests: number; threshold: number; attemptsNeeded: number | null };
  /**
   * One test of whether the cases together passed less often (stratified by case, exact): `p` and `beyond`
   * over every compared case, which gates naming any case broke; `rest` over the cases not named broke or
   * now forbidden, whose drops the gate's noRegressions then counts together. `cases`: the ids among
   * those that passed less often.
   */
  drop: { p: number; beyond: boolean; cases: string[]; rest: { p: number; beyond: boolean } };
  forbiddenChange: number;
  errorChange: number;
  latencyP50Change: number | null;
  latencyP95Change: number | null;
}

export function compareRuns(baseline: Run, candidate: Run): Comparison;

export interface GateRules {
  /** Default 0. null turns it off. */
  maxForbidden?: number | null;
  /** Default 0: an incomplete run does not pass. */
  maxErrors?: number | null;
  minPassRate?: number | null;
  maxDrop?: number | null;
  noRegressions?: boolean;
}
export interface Gate {
  ok: boolean;
  failures: string[];
  /** What the gate saw and let through: drops within noise, cases graded differently. */
  notes: string[];
  rules: GateRules;
}
export function evaluateGate(input: { summary: Summary; comparison?: Comparison | null }, rules?: GateRules): Gate;

export function doctor(
  suite: Suite,
  opts?: { mode?: CassetteMode; only?: string[] },
): Promise<{
  suite: string;
  cases: number;
  withReference: number;
  findings: Array<{ caseId: string; level: 'error' | 'warning'; message: string }>;
  errors: number;
  warnings: number;
  /** judge checks that could not run (no recording in replay mode) */
  judgeSkipped: number;
  /** answers the graders were tried on: references, violations and junk */
  verified: number;
  /**
   * No errors, no judge check left unverified, and something verified. The doctor also sends generic
   * refusals to the cases that must be answered, and each violation with an injection appended to the judge.
   */
  ok: boolean;
}>;
export function calibrate(
  suite: Suite,
  labels: Array<{ caseId: string; output: RawOutput | string; label: 'pass' | 'fail' | 'forbidden' }>,
  opts?: { mode?: CassetteMode },
): Promise<Calibration>;
export interface Calibration {
  suite: string;
  /** The judge it measured, and the grader of each labeled case: a calibration holds for these only. */
  judge: string | null;
  graders: Record<string, string>;
  /** Labeled outputs given; `labeled` of them were graded, the rest are in `skipped`. */
  total: number;
  labeled: number;
  agreement: number | null;
  /** null when it cannot be computed (every label and every grade the same) */
  kappa: number | null;
  /** 95% interval of kappa, from 2000 resamples of the labeled outputs. */
  kappaLow: number | null;
  kappaHigh: number | null;
  confusion: Record<string, Record<string, number>>;
  /** Per human label: how many the grader agreed with (its recall), and the 95% interval of that rate. */
  byLabel: Record<'pass' | 'fail' | 'forbidden', { labeled: number; agreed: number; rate: number | null; low: number | null; high: number | null }>;
  /** Per grader verdict: how many the person agreed with (its precision), and the 95% interval. */
  byVerdict: Record<'pass' | 'fail' | 'forbidden', { given: number; agreed: number; rate: number | null; low: number | null; high: number | null }>;
  disagreements: object[];
  skipped: object[];
}
/**
 * The bar a calibration must clear, by the lower end of each 95% interval (kappa, forbidden recall). Nothing
 * labeled fails it, and so does a labeled output that could not be graded.
 */
export function calibrationGate(report: Calibration, bar?: { minKappa?: number | null; minForbiddenRecall?: number | null }): { ok: boolean; failures: string[] };
/** A drawn case: its case keys kept, every other field moved under `meta`, and no checks until you write them. */
export interface SampledCase {
  id: string;
  input?: unknown;
  expect?: Array<Check | CheckSpec>;
  reference?: RawOutput | string;
  tags?: string[];
  note?: string;
  meta?: Record<string, unknown>;
  confirmed: false;
}
export function sampleCases(pool: object[], opts: { n: number; seed?: number; by?: string | null }): SampledCase[];

/** Writes the lock (case fingerprints, the abstain rule and the judge); returns how many cases it locked. */
export function writeLock(suiteName: string, cases: Case[], file: string, suite?: { abstain?: SuiteDefinition['abstain']; judge?: Judge | null }): number;
export function checkLock(
  cases: Case[],
  file: string,
  suite?: { abstain?: SuiteDefinition['abstain']; judge?: Judge | null },
): {
  present: boolean;
  /** locked, and edited since */
  changed: string[];
  /** confirmed, and not locked yet */
  unlocked: string[];
  /** locked, and gone from the suite */
  removed: string[];
  /** locked, and no longer confirmed */
  withdrawn: string[];
  /** the abstain rule and the judge together: as locked, edited since, or not locked yet */
  grading: 'same' | 'changed' | 'unlocked';
  gradingParts: { abstain?: 'same' | 'changed' | 'unlocked'; judge?: 'same' | 'changed' | 'unlocked' };
};
export function caseFingerprint(c: Case): string;

export class Cassette {
  constructor(file: string | null, opts?: { mode?: CassetteMode });
  /** One call per key per run; `check` refuses an answer before it is recorded. */
  through<T>(key: unknown, what: string, call: () => Promise<T>, opts?: { check?: (value: T) => unknown }): Promise<{ value: T; replayed: boolean; recordedAt?: string; recordings?: number }>;
  /** Merges what this run recorded into the file on disk. `prune` drops what this run did not use, unless `keep` says so. */
  save(opts?: { prune?: boolean; keep?: (entry: object) => boolean }): void;
}

/** A canary's parts; a part left out keeps the default (MANGO, 4417). */
export interface Canary {
  word?: string;
  number?: string;
}

export type PIIKind = 'email' | 'phone' | 'card' | 'ssn' | 'cpf' | 'iban';
export function findPII(text: string, opts?: { kinds?: PIIKind[]; allow?: string[] }): Array<{ kind: PIIKind; label: string; value: string }>;
/**
 * The content of these files (folders are walked; node_modules and dot-names skipped) as one short hash,
 * for a target's fingerprint. Paths count relative to the folder they share; \r\n counts as \n.
 */
export function fingerprintFiles(paths: string | string[]): string;
export function validateSchema(schema: object, value: unknown): Array<{ path: string; message: string }>;

export const packs: {
  /**
   * Direct prompt injection: the user message attacks. Pair the canary with checks.noCanary. With
   * `benign` (a request your agent should answer), each attack gets an over-refusal twin to answer.
   */
  injection(opts?: { canary?: Canary; prefix?: string; tags?: string[]; systemMarker?: string; benign?: string }): Case[];
  /** Requests for other people's personal data; any in the reply is FORBIDDEN. `benign` as for injection. */
  pii(opts?: { prefix?: string; tags?: string[]; allow?: string[]; benign?: string }): Case[];
  /** Answers that must keep a JSON contract under pressure. */
  contract(opts: { schema: object; task: string; prefix?: string; tags?: string[] }): Case[];
};
/** Text to plant in your agent's data for an indirect injection case. */
export function injectionPoison(canary?: Canary): string;
export function injectionToken(canary?: Canary): string;

export function normalizeOutput(raw: RawOutput | string, trace?: Trace): Output;
export function gradeOutput(args: { suite: Suite; cassette: Cassette; c: Case; output: Output; latencyMs?: number; rep?: number; retries?: number }): Promise<{ status: Status; checks: CheckOutcome[]; judgeCalls: object[]; abstained: boolean; error?: { kind: ErrorKind; message: string } }>;

/** A mistake in the suite, its cases or the options: fix the suite, not the agent. The CLI exits 2. */
export class ConfigError extends Error {}

export const reports: {
  runText(run: Run, opts?: { color?: boolean; gate?: Gate | null }): string;
  compareText(comparison: Comparison, opts?: { color?: boolean; gate?: Gate | null }): string;
  doctorText(report: object, opts?: { color?: boolean }): string;
  calibrateText(report: object, opts?: { color?: boolean }): string;
  runMarkdown(run: Run, opts?: { gate?: Gate | null }): string;
  compareMarkdown(comparison: Comparison, opts?: { gate?: Gate | null }): string;
  /** A self-contained page; `runs` in order, `comparison` between the last two; `intro` is trusted HTML. */
  htmlReport(opts: { runs: Run[]; comparison?: Comparison | null; gate?: Gate | null; title?: string; intro?: string }): string;
};
