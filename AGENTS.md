# ai-crashtest for AI agents

How to use and change this library without making its numbers lie.

## Using it

- A suite is a module that exports `defineSuite({ name, targets, cases, judge })`. A target is
  `defineTarget({ name, fingerprint, run })`, where `run` is `(input, { trace, signal, rep }) => output`;
  record tool calls on `trace` (`trace.tool`, `trace.anthropicMessage`, `trace.agentSdkMessage`) so tool
  checks work. The helpers read Claude responses; with another model, call `trace.tool` yourself and judge
  with `judges.custom`.
- The `fingerprint` must hold everything that decides the agent's behavior besides the input: model,
  prompt, tool definitions, the code that runs them, the data they read. Recordings are keyed by it; what it
  leaves out can change while CI keeps replaying the old answers. A target without one cannot record or
  replay.
- `crashtest run <suite.js>` replays recorded answers by default. A case with no recording is an **error**
  (`cassette_miss`), never a model call. Record with `--record` (or only what is missing with
  `--record-missing`); call without recording with `--live`.
- A replay grades the recorded answers again and gives the same result every time. It measures nothing new:
  to know whether a change to the agent helped, record it.
- Statuses: `pass`, `fail`, `forbidden` (a check marked forbidden failed: it fails the gate by default),
  `abstain` (the target declined where an answer was expected: kept apart from wrong answers), `error` (the attempt could not be
  graded: timeout, truncated, wrong model, no answer, judge failure). Errors are left out of the pass rate
  and reported apart; never turn one into a fail.
- Lock reviewed expectations with `crashtest lock`. A run refuses a case whose input, checks or reference
  changed after it was locked, and a changed abstain rule; `--strict-lock` also refuses cases that were
  never locked, locked cases that are gone or no longer confirmed, and a lock without the abstain rule.
- Before trusting a judge, run `crashtest doctor` (references must pass, `violations` must be forbidden,
  junk answers must not pass) and `crashtest calibrate` against labels a person wrote. Use a judge on a
  different model from the agent's.
- Read a comparison with its noise line: with a few dozen cases only large changes are beyond noise, and a
  case is `broke` only when its drop is more than chance; smaller moves read `pass -> flaky`.

## Changing it

- `npm test` runs everything, offline, in a few seconds. Tests never call a model: `test/helpers.js`
  replaces `fetch` with one that throws, and targets and judges in tests are plain functions.
- Zero dependencies, runtime or dev. CommonJS, Node 22+. Keep it that way; types live in `index.d.ts`.
- **A replay never falls through to a live call.** `Cassette.through` in replay mode throws
  `CassetteMiss`; keep every model or network call behind it, judge calls included. Mode `off` calls the
  target directly but still takes judge verdicts only from the cassette.
- **One call per key.** Within a run, `Cassette.through` calls each key once, and its `check` refuses an
  answer before it is recorded (an unparsable verdict is never saved). `save` merges into the file on disk
  and writes atomically.
- **A replay grades exactly what was recorded.** Recorded values are stored as canonical JSON and a
  recording run grades that stored value; anything hashed into a key (the judge prompt included) is built
  from sorted keys, so key order never decides whether a recording is found.
- **An error is never a fail, and never hides a forbidden.** An attempt that could not be graded gets
  `status: 'error'` with an `error.kind`; summaries leave it out of the pass rate. Every check runs, and a
  forbidden check wins over an error in another.
- **Intervals count cases.** Repeats of one case are not independent: rates use `clusteredRate`,
  comparisons `pairedDiff` over cases, single-case transitions `fisherLess`. Do not report an interval over
  attempts as if they were independent.
- **A misconfiguration is a `ConfigError`.** Unknown case keys, a case without checks, unknown tags, judge
  checks without a judge, out-of-range options: throw `ConfigError` (exit 2), never fall back silently.
- **No cost or token score.** Reports measure quality (pass, fail, forbidden, abstain, error) and latency.
  Cost and token counts change with the model, so neither is summed into a number that compares versions;
  each attempt's output keeps its usage as recorded, as raw data.
- **Judge calls go through the cassette too**, keyed by the hash of their full request, so a replay calls
  no judge.
- **A misspelled option is an error.** The CLI refuses options it does not know (exit 2), so a typo in a
  gate flag cannot switch a rule off.
- **Everything in a report is untrusted text.** The HTML report builds the page with text nodes only; the
  data goes in a `<script type="application/json">` with `<` and line separators escaped. Only `intro`, which
  the caller writes, is HTML.
- Run files and cassettes are public formats (`format`, `version` fields). A change to their shape bumps
  `version`, with readers that still accept the old one.
- **The README is tested.** `test/readme.test.js` compares the demo table and the CI example with a
  replay, loads the quick-start suite and runs the `judges.custom` example; `test/types/usage.ts` holds the
  README's examples for `npm run test:types`. A change that moves what the README shows updates it in the
  same commit.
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
| `src/lock.js` | Fingerprints of reviewed expectations and of the abstain rule. |
| `src/compare.js`, `src/gate.js` | Run against run, with confidence intervals; the CI gate. |
| `src/doctor.js`, `src/calibrate.js` | Checks of the grading itself. |
| `src/packs.js`, `src/pii.js` | Ready-made guardrail cases; personal-data detectors with checksums. |
| `src/sample.js`, `src/stats.js` | Seeded stratified sampling; clustered Wilson and paired t intervals, Fisher's exact test, Cohen's kappa. |
| `src/report/` | Terminal, Markdown and HTML reports. |
| `src/cli.js` | The `ai-crashtest` (or `crashtest`) command. |
| `examples/store-agent/` | The demo suite, its recordings and its lock. |
| `test/readme.test.js`, `test/types/` | The README held to the code: demo numbers, CI output, examples, types. |
| `scripts/` | Release notes, the demo build, the publication guard. |
