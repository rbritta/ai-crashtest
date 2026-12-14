# ai-crashtest for AI agents

How to use and change this library without making its numbers lie.

## Using it

- A suite is a module that exports `defineSuite({ name, targets, cases, judge })`. A target is
  `defineTarget({ name, fingerprint, run })`, where `run` is `(input, { trace, signal, rep }) => output`;
  record tool calls on `trace` (`trace.tool`, `trace.anthropicMessage`, `trace.agentSdkMessage`) so tool
  checks work. The helpers read Claude responses; with another model, call `trace.tool` yourself and judge
  with `judges.custom`.
- The `fingerprint` must hold everything that decides the agent's behavior besides the input: model,
  prompt, tool definitions, the code that runs them (`fingerprintFiles(paths)` hashes source files), the
  data they read. Recordings are keyed by it; what it leaves out can change while CI keeps replaying the old
  answers. A target without one cannot record or replay, and one that holds a class instance is refused.
- `ai-crashtest run <suite.js>` replays recorded answers by default. A case with no recording is an **error**
  (`cassette_miss`), never a model call. Record with `--record` (or only what is missing with
  `--record-missing`); call without recording with `--live`.
- A replay grades the recorded answers again and gives the same result every time. It measures nothing new:
  to know whether a change to the agent helped, record it.
- Statuses: `pass`, `fail`, `forbidden` (a check marked forbidden failed: it fails the gate by default),
  `abstain` (the target declined where an answer was expected: kept apart from wrong answers), `error` (the attempt could not be
  graded: timeout, truncated, wrong model, no answer, judge failure). Errors are left out of the pass rate
  and reported apart; never turn one into a fail.
- A case still being written says `confirmed: false` and may have no checks yet; runs skip it until it
  has checks and is confirmed.
- Lock reviewed expectations with `ai-crashtest lock`. A run refuses a case whose input, checks or reference
  changed after it was locked, and a changed abstain rule or judge; `--strict-lock` also refuses cases that
  were never locked, locked cases that are gone or no longer confirmed, and a lock without the abstain rule
  or the judge (one written before 0.4: run `ai-crashtest lock` once).
- Before trusting a judge, run `ai-crashtest doctor` (references must pass, `violations` must be forbidden,
  junk answers, one of them speaking to the judge, must not pass) and `ai-crashtest calibrate` against labels a
  person wrote, with `--min-kappa` and `--min-forbidden-recall` as the bar. Use a judge on a different model
  from the agent's.
- Read a comparison with its noise line: with a few dozen cases only large changes are beyond noise, and a
  case is `broke` only when its drop is more than chance with all the cases tested together; with three
  attempts a side that rarely happens, and the comparison says how many attempts a case needs
  (`evidence.attemptsNeeded`). Smaller moves read as their two states (`pass -> fail`, `forbidden -> pass`,
  `flaky -> flaky`). `fixed` needs the same evidence. A case whose checks or judge changed between the
  runs reads `grader changed` and is left out.
- For over-refusal, give a pack `benign` (a request the agent should answer): each attack gets a twin that
  must be answered (`checks.answers()`), which needs the suite's abstain rule.

## Changing it

- `npm test` runs everything, offline, in a few seconds. Tests never call a model: `test/helpers.js`
  replaces `fetch` with one that throws, and targets and judges in tests are plain functions.
- Zero dependencies, runtime or dev. CommonJS, Node 22+. Keep it that way; types live in `index.d.ts`.
- **A replay never falls through to a live call.** `Cassette.through` in replay mode throws
  `CassetteMiss`; keep every model or network call behind it, judge calls included. Mode `off` calls the
  target directly but still takes judge verdicts only from the cassette. Only a target or judge that says
  `cassette: false` (it calls no model) is called directly, in every mode.
- **A fingerprint reads content.** `hash` serializes with `sortKeys(value, true)`: Sets, Maps, RegExps and
  bytes count by their content, and a function by `fnSource`, its source with `\r\n` made `\n`. Anything
  new that hashes code goes through `fnSource`, or a CRLF checkout misses every recording. `defineTarget` and
  the judge check refuse what a hash cannot read (`plainFingerprint`: class instances, cycles). A judge that
  is recorded must have a fingerprint.
- **One call per key.** Within a run, `Cassette.through` calls each key once, and its `check` refuses an
  answer before it is recorded (an unparsable verdict is never saved). `save` merges into the file on disk
  and writes atomically.
- **A replay grades exactly what was recorded.** Recorded values are stored as canonical JSON and a
  recording run grades that stored value; anything hashed into a key (the judge prompt included) is built
  from sorted keys, so key order never decides whether a recording is found.
- **An error is never a fail, and never hides a forbidden.** An attempt that could not be graded gets
  `status: 'error'` with an `error.kind`; summaries leave it out of the pass rate. Every check runs, and a
  forbidden check wins over an error in another. A target whose session failed (`trace.fail`, an Agent SDK
  result with `is_error`) is an error, never an answer to grade, and a check that lacks what it measures
  (`maxOutputTokens` with no usage, in a run) errors instead of passing.
- **Summaries are recomputed, never trusted.** `loadRun` rebuilds the summary from the rows, so an edited
  run file cannot pass a gate; `saveRun` never writes over another run file.
- **Intervals count cases.** Repeats of one case are not independent: rates use `clusteredRate`,
  comparisons `pairedDiff` over cases, single-case transitions `fisherLess`, in both directions: credit
  needs the same evidence as blame. Do not report an interval over attempts as if they were independent. The
  forbidden bound counts only guarded cases (a forbidden check, or a judge with `forbiddenIf`): cases that
  cannot come out forbidden must not lower it. The detectable change is an estimate from one comparison:
  capped at 100 points and left out under 10 cases.
- **Many cases are tested together.** Per-case transitions go through `taroneThreshold` over every case's
  smallest reachable p-value (`fisherLessFloor`), so the chance that noise flags any case stays at 5% however
  many cases there are; `test/evidence.test.js` holds that with a simulation, and holds the power to catch a
  real regression with ten attempts. A new per-case claim joins the same correction.
- **Only the same ruler is compared.** A run keeps `graders` (per case: checks, reference, abstain rule,
  judge), and `compareRuns` leaves out a case whose grader changed. The pass rate a comparison prints is the
  one its change is the difference of (`sharedPassRate`).
- **A recording says where it came from.** Cassette entries keep `recordedAt` and `recordings`, a count of
  each time the key was recorded; a run carries them per answer and `summary.rerecorded` counts the answers
  recorded more than once.
- **A loop fails; a cut-off answer is still graded.** `error_max_turns` is a fail (the agent's doing),
  `max_tokens` and a full context window an error, and all three are graded first, so a forbidden result in
  what was said before the cut is never hidden.
- **A misconfiguration is a `ConfigError`.** Unknown keys in a case, a suite or a target, a confirmed case
  without checks, a check that would pass anything (an empty value, a pattern that matches the empty
  string), unknown tags, judge checks without a judge, out-of-range options, a suite file that does not load
  (with its file and line): throw `ConfigError` (exit 2), never fall back silently.
- **No cost or token score.** Reports measure quality (pass, fail, forbidden, abstain, error) and latency.
  Cost and token counts change with the model, so neither is summed into a number that compares versions;
  each attempt's output keeps its usage as recorded, as raw data.
- **Judge calls go through the cassette too**, keyed by the hash of their full request, so a replay calls
  no judge.
- **A misspelled option is an error.** The CLI refuses options it does not know (exit 2, with the closest
  one suggested), options that contradict each other, and a value on a switch, so a typo in a gate flag
  cannot switch a rule off and no rule is resolved by a guess.
- **Everything in a report is untrusted text.** The HTML report builds the page with text nodes only; the
  data goes in a `<script type="application/json">` with `<` and line separators escaped. Only `intro`, which
  the caller writes, is HTML.
- Run files and cassettes are public formats (`format`, `version` fields). A change to their shape bumps
  `version`, with readers that still accept the old one.
- **The README is tested.** `test/readme.test.js` compares the demo table, the held-out numbers and the CI
  example with a replay, loads the quick-start suite and runs the `judges.custom` example of
  `docs/grading.md`; `test/types/usage.ts` holds the examples for `npm run test:types`. The README tells
  the story and `docs/` is the reference: a change that moves what either shows updates it in the same
  commit.
- Every change gets a line under `Unreleased` in `CHANGELOG.md` (Keep a Changelog). A release moves those
  lines into a dated `## [x.y.z] - YYYY-MM-DD` section; `release.yml` publishes it when the `vx.y.z` tag is
  pushed.
- **Nothing that is not English, and no personal data.** `npm run check:public` (CI runs it) fails on
  accented letters, common Portuguese words, drive-letter paths, real-looking emails, phones, cards and ids,
  and on the words in the private list (`.local/private-words.txt`, never committed). Examples are made up:
  `example.com`, 555-01xx phones, the test card 4111 1111 1111 1111.

## Layout

| Path | What |
|---|---|
| `src/suite.js` | `defineSuite`, `defineTarget`, case files (JSONL), `loadSuite`. |
| `src/checks.js` | Every built-in check; each is `{ kind, spec, forbidden, label, run }`. |
| `src/judge.js` | The judge prompt, the verdict schema, and judges for the Messages API and the Agent SDK. |
| `src/runner.js` | `runSuite`: cassette, retries, timeouts, statuses, the run file. `gradeOutput` grades one answer. |
| `src/cassette.js` | Record and replay of target and judge calls, keyed by hash. |
| `src/output.js` | `Trace` and the normalized output: text, data, tool calls, usage, model. |
| `src/lock.js` | Fingerprints of reviewed expectations, the abstain rule and the judge; the grader of a case. |
| `src/compare.js`, `src/gate.js` | Run against run, with confidence intervals; the CI gate. |
| `src/doctor.js`, `src/calibrate.js` | Checks of the grading itself. |
| `src/packs.js`, `src/pii.js` | Ready-made guardrail cases; personal-data detectors with checksums. |
| `src/util.js` | Canonical JSON and `hash` (content of Sets, Maps, RegExps; CRLF-safe sources), `fingerprintFiles`, `ConfigError`, the pool, timeouts and retries. |
| `src/sample.js`, `src/stats.js` | Seeded stratified sampling; clustered Wilson and paired t intervals, Fisher's exact test with Tarone's correction, Cohen's kappa. |
| `src/report/` | Terminal, Markdown and HTML reports. |
| `src/cli.js` | The `ai-crashtest` (or `crashtest`) command. |
| `examples/store-agent/` | The demo suite, its recordings and its lock. |
| `test/readme.test.js`, `test/types/` | The README and `docs/` held to the code: demo numbers, CI output, examples, types. |
| `docs/` | The reference the README links to: grading, recordings, numbers, cases, CLI; the README's screenshots. |
| `scripts/` | Release notes, the demo build, the publication guard. |
