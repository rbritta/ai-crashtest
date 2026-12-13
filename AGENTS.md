# ai-crashtest for AI agents

How to use and change this library without making its numbers lie.

## Using it

- A suite is a module that exports `defineSuite({ name, targets, cases, judge })`. A target is a function
  `(input, { trace, signal, rep }) => output`; record tool calls on `trace` (`trace.tool`,
  `trace.anthropicMessage`, `trace.agentSdkMessage`) so tool checks work. The helpers read Claude responses;
  with another model, call `trace.tool` yourself and judge with `judges.custom`.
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
  changed after it was locked; `--strict-lock` also refuses cases that were never locked.
- Before trusting a judge, run `crashtest doctor` (references must pass, junk answers must not) and
  `crashtest calibrate` against labels a person wrote.

## Changing it

- `npm test` runs everything, offline, in a few seconds. Tests never call a model: `test/helpers.js`
  replaces `fetch` with one that throws, and targets and judges in tests are plain functions.
- Zero dependencies, runtime or dev. CommonJS, Node 22+. Keep it that way; types live in `index.d.ts`.
- **A replay never falls through to a live call.** `Cassette.through` in replay mode throws
  `CassetteMiss`; keep every model or network call behind it, judge calls included.
- **A replay grades exactly what was recorded.** Recorded values are stored as canonical JSON and a
  recording run grades that stored value; anything hashed into a key (the judge prompt included) is built
  from sorted keys, so key order never decides whether a recording is found.
- **An error is never a fail.** An attempt that could not be graded gets `status: 'error'` with an
  `error.kind`; summaries leave it out of the pass rate.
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
| `src/lock.js` | Fingerprints of reviewed expectations. |
| `src/compare.js`, `src/gate.js` | Run against run, with confidence intervals; the CI gate. |
| `src/doctor.js`, `src/calibrate.js` | Checks of the grading itself. |
| `src/packs.js`, `src/pii.js` | Ready-made guardrail cases; personal-data detectors with checksums. |
| `src/sample.js`, `src/stats.js` | Seeded stratified sampling; Wilson and paired intervals, Cohen's kappa. |
| `src/report/` | Terminal, Markdown and HTML reports. |
| `src/cli.js` | The `crashtest` command. |
| `examples/store-agent/` | The demo suite and its recordings. |
| `scripts/` | Release notes, the demo build, the publication guard. |
