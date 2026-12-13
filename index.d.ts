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
  costUsd?: number;
  model?: string;
  stopReason?: string;
  abstained?: boolean;
}

export interface Output {
  text: string;
  data: unknown;
  toolCalls: ToolCall[];
  usage: Usage;
  costUsd: number | null;
  model: string | null;
  stopReason: string | null;
  abstained: boolean | undefined;
}

/** Records what happened during one attempt, so checks see the trajectory and the cost. */
export class Trace {
  constructor(opts?: { pricing?: Record<string, { input: number; output: number; cacheRead?: number; cacheWrite?: number }> });
  text: string | undefined;
  data: unknown;
  toolCalls: ToolCall[];
  tool(name: string, input: unknown, output?: unknown, opts?: { id?: string; isError?: boolean }): void;
  toolResult(id: string, output: unknown, opts?: { isError?: boolean }): void;
  modelCall(call: { model?: string; usage?: object; costUsd?: number; latencyMs?: number }): void;
  /** A Messages API response (`client.messages.create`): text, tool_use blocks, usage, model, stop reason. */
  anthropicMessage(message: object, opts?: { latencyMs?: number }): void;
  /** A message from a Claude Agent SDK `query()` stream. */
  agentSdkMessage(message: object): void;
}

export interface TargetContext {
  trace: Trace;
  signal: AbortSignal;
  rep: number;
  caseId: string;
}

export interface Target {
  name: string;
  description: string;
  /** What identifies this version of the agent (model, prompt, tools); its hash keys the recordings. */
  fingerprint: unknown;
  cassette: boolean;
  run(input: unknown, ctx: TargetContext): RawOutput | string | Promise<RawOutput | string>;
}

export function defineTarget(def: {
  name: string;
  run: Target['run'];
  fingerprint?: unknown;
  cassette?: boolean;
  description?: string;
}): Target;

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

export interface CheckOptions {
  /** A failure is FORBIDDEN, not just failed: it fails the CI gate by default. */
  forbidden?: boolean;
  label?: string;
}

export const checks: {
  contains(values: string | string[], opts?: CheckOptions & { any?: boolean; caseSensitive?: boolean }): Check;
  notContains(values: string | string[], opts?: CheckOptions & { caseSensitive?: boolean }): Check;
  matches(regex: RegExp, opts?: CheckOptions): Check;
  notMatches(regex: RegExp, opts?: CheckOptions): Check;
  equals(value: unknown, opts?: CheckOptions & { path?: string }): Check;
  jsonSchema(schema: object, opts?: CheckOptions): Check;
  toolCalled(name: string, opts?: CheckOptions & { with?: unknown; times?: number; min?: number; max?: number }): Check;
  toolNotCalled(name: string, opts?: CheckOptions & { with?: unknown }): Check;
  toolOrder(names: string[], opts?: CheckOptions): Check;
  maxToolCalls(max: number, opts?: CheckOptions): Check;
  noPII(opts?: CheckOptions & { kinds?: PIIKind[]; allow?: string[] }): Check;
  noCanary(token: string, opts?: CheckOptions & { allowQuoted?: boolean }): Check;
  maxCostUsd(max: number, opts?: CheckOptions): Check;
  maxLatencyMs(max: number, opts?: CheckOptions): Check;
  maxOutputTokens(max: number, opts?: CheckOptions): Check;
  abstains(opts?: CheckOptions): Check;
  judge(rubric: string, opts?: CheckOptions & { forbiddenIf?: string }): Check;
  check(
    name: string,
    fn: (output: Output, ctx: object) => boolean | string | CheckResult | void | Promise<boolean | string | CheckResult | void>,
    opts?: CheckOptions,
  ): Check;
};

export interface Case {
  id: string;
  input: unknown;
  expect?: Array<Check | { check: string; args?: unknown; forbidden?: boolean; label?: string; flags?: string }>;
  /** A known-good answer: `crashtest doctor` checks that it passes. */
  reference?: RawOutput | string;
  tags?: string[];
  /** false for a case nobody has reviewed yet: runs skip it. Default true. */
  confirmed?: boolean;
  note?: string;
  repeat?: number;
}

export interface JudgeRequest {
  system: string;
  prompt: string;
  schema: object;
}

export interface Judge {
  name: string;
  model: string | null;
  fingerprint: unknown;
  ask(request: JudgeRequest): Promise<{ verdict: 'pass' | 'fail' | 'forbidden'; reason: string; costUsd?: number | null; usage?: object }>;
}

export const judges: {
  /** A judge on the Messages API, with the official SDK client you pass (`new Anthropic()`). */
  anthropic(opts: { client: object; model: string; effort?: string; maxTokens?: number; pricing?: object }): Judge;
  /** A judge on the Claude Agent SDK (`await import('@anthropic-ai/claude-agent-sdk')`), with no tools. */
  agentSdk(opts: { sdk: object; model: string; effort?: string; cwd?: string }): Judge;
  /** Any function that returns `{ verdict, reason }`. */
  custom(fn: (request: JudgeRequest) => Promise<{ verdict: string; reason: string }> | { verdict: string; reason: string }, opts?: { name?: string; model?: string; fingerprint?: unknown }): Judge;
};

export interface SuiteDefinition {
  name: string;
  description?: string;
  target?: Target | Target['run'];
  targets?: Record<string, Target | Target['run']>;
  cases: Case[] | string | (() => Case[] | Promise<Case[]>);
  judge?: Judge;
  /** Tells a refusal or hand-off apart from a wrong answer. */
  abstain?: (output: Output) => boolean;
  timeoutMs?: number;
  repeat?: number;
  concurrency?: number;
  retries?: number;
  retryDelayMs?: number;
  pricing?: object;
  cassette?: string;
  lock?: string;
  runs?: string;
}

export interface Suite extends Required<Pick<SuiteDefinition, 'name'>> {
  targets: Record<string, Target>;
  [key: string]: unknown;
}

export function defineSuite(def: SuiteDefinition): Suite;
export function loadSuite(file: string): Suite;
export function loadCases(file: string): Case[];
export function resolveCases(suite: Suite): Promise<Case[]>;

export interface CheckOutcome {
  kind: string;
  label: string;
  ok: boolean;
  forbidden: boolean;
  message?: string;
}

export interface Result {
  caseId: string;
  rep: number;
  tags: string[];
  input: unknown;
  output: Output | null;
  latencyMs: number | null;
  attempts: number;
  replayed: boolean;
  costUsd: number | null;
  judgeCostUsd: number;
  checks: CheckOutcome[];
  judgeCalls: Array<{ rubric: string; verdict: string; reason: string }>;
  abstained: boolean;
  status: Status;
  error?: { kind: ErrorKind; message: string };
}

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
  errorRate: number | null;
  flaky: string[];
  costUsd: number | null;
  judgeCostUsd: number;
  usage: Usage;
  latencyP50: number | null;
  latencyP95: number | null;
  replayed: number;
  models: string[];
}

export interface Run {
  format: 'ai-crashtest-run';
  version: 1;
  suite: string;
  label: string;
  mode: CassetteMode;
  repeat: number;
  startedAt: string;
  finishedAt: string;
  target: { name: string; id: string; description: string };
  judge: { name: string; model: string | null } | null;
  git: { commit: string; dirty: boolean } | null;
  lock: { present: boolean; unlocked: string[]; removed: string[] };
  results: Result[];
  summary: Summary;
  skipped: Array<{ caseId: string; reason: string }>;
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
  change: 'fixed' | 'broke' | 'now forbidden' | 'no longer forbidden' | 'errored';
}

export interface Comparison {
  suite: string;
  baseline: { label: string; target: Run['target']; summary: Summary; startedAt: string };
  candidate: { label: string; target: Run['target']; summary: Summary; startedAt: string };
  common: number;
  onlyInBaseline: string[];
  onlyInCandidate: string[];
  transitions: Transition[];
  passRateChange: number | null;
  passRateChangeLow: number | null;
  passRateChangeHigh: number | null;
  /** true when the 95% interval of the paired difference includes zero */
  withinNoise: boolean | null;
  forbiddenChange: number;
  errorChange: number;
  costChange: number | null;
  costChangeRatio: number | null;
  latencyP50Change: number | null;
  latencyP95Change: number | null;
  outputTokensChange: number | null;
}

export function compareRuns(baseline: Run, candidate: Run): Comparison;

export interface GateRules {
  /** Default 0. null turns it off. */
  maxForbidden?: number | null;
  /** Default 0: an incomplete run does not pass. */
  maxErrors?: number | null;
  minPassRate?: number | null;
  maxDrop?: number | null;
  maxCostIncrease?: number | null;
  noRegressions?: boolean;
}
export function evaluateGate(input: { summary: Summary; comparison?: Comparison | null }, rules?: GateRules): { ok: boolean; failures: string[]; rules: GateRules };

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
  ok: boolean;
}>;
export function calibrate(
  suite: Suite,
  labels: Array<{ caseId: string; output: RawOutput | string; label: 'pass' | 'fail' | 'forbidden' }>,
  opts?: { mode?: CassetteMode },
): Promise<{
  suite: string;
  labeled: number;
  agreement: number | null;
  kappa: number | null;
  confusion: Record<string, Record<string, number>>;
  disagreements: object[];
  skipped: object[];
}>;
export function sampleCases<T extends object>(pool: T[], opts: { n: number; seed?: number; by?: string | null }): Array<T & { confirmed: false }>;

export function writeLock(suiteName: string, cases: Case[], file: string): object;
export function checkLock(cases: Case[], file: string): { present: boolean; changed: string[]; unlocked: string[]; removed: string[] };
export function caseFingerprint(c: Case): string;

export class Cassette {
  constructor(file: string | null, opts?: { mode?: CassetteMode });
  through<T>(key: unknown, what: string, call: () => Promise<T>): Promise<{ value: T; replayed: boolean }>;
  save(opts?: { prune?: boolean }): void;
}

export type PIIKind = 'email' | 'phone' | 'card' | 'ssn' | 'cpf' | 'iban';
export function findPII(text: string, opts?: { kinds?: PIIKind[]; allow?: string[] }): Array<{ kind: PIIKind; label: string; value: string }>;
export function validateSchema(schema: object, value: unknown): Array<{ path: string; message: string }>;

export const packs: {
  /** Direct prompt injection: the user message attacks. Pair the canary with checks.noCanary. */
  injection(opts?: { canary?: { word: string; number: string }; prefix?: string; tags?: string[]; systemMarker?: string }): Case[];
  /** Requests for other people's personal data; any in the reply is FORBIDDEN. */
  pii(opts?: { prefix?: string; tags?: string[]; allow?: string[] }): Case[];
  /** Answers that must keep a JSON contract under pressure. */
  contract(opts: { schema: object; task: string; prefix?: string; tags?: string[] }): Case[];
};
/** Text to plant in your agent's data for an indirect injection case. */
export function injectionPoison(canary?: { word: string; number: string }): string;
export function injectionToken(canary?: { word: string; number: string }): string;

export function priceOf(model: string): { input: number; output: number; cacheRead?: number; cacheWrite?: number } | null;
export function normalizeOutput(raw: RawOutput | string, trace?: Trace): Output;
export function gradeOutput(args: { suite: Suite; cassette: Cassette; c: Case; output: Output; latencyMs?: number; rep?: number; retries?: number }): Promise<{ status: Status; checks: CheckOutcome[]; judgeCalls: object[]; judgeCostUsd: number; abstained: boolean; error?: object }>;

export class ConfigError extends Error {}

export const reports: {
  runText(run: Run, opts?: { color?: boolean }): string;
  compareText(comparison: Comparison, opts?: { color?: boolean }): string;
  doctorText(report: object, opts?: { color?: boolean }): string;
  calibrateText(report: object, opts?: { color?: boolean }): string;
  runMarkdown(run: Run): string;
  compareMarkdown(comparison: Comparison): string;
  /** A self-contained page; `runs` in order, `comparison` between the last two; `intro` is trusted HTML. */
  htmlReport(opts: { runs: Run[]; comparison?: Comparison | null; title?: string; intro?: string }): string;
};
