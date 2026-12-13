# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- A case forbidden in every attempt that now passes every one is `fixed` again, the mirror of `broke`; 0.3.1 asked such a case for a significant drop too, which a single attempt can never show, so a one-attempt suite read every such case as `forbidden -> pass`.

## [0.3.1] - 2026-12-13

Places where a recording could outlive the version it measured, an answer could pass without being graded, and a report could credit chance.

### Changed

- A fingerprint reads the content of Sets, Maps, RegExps and bytes; before, each hashed as `{}`, so changing one replayed old answers. A function's source counts with `\r\n` made `\n`, so a Windows checkout with CRLF line endings replays a recording made on Linux. A fingerprint that holds a class instance, or contains itself, is refused. Plain data hashes as before: existing recordings still replay.
- A judge you write yourself needs `ask` and a `fingerprint`, or the suite is refused; before, one without a fingerprint kept replaying old verdicts after it changed.
- `fixed` needs the same evidence as `broke`: a case that was forbidden in some attempts and now passes is `fixed` only when its forbidden attempts fell beyond chance; otherwise it reads `forbidden -> pass`. In the demo's v2 to v3, three injection cases are fixed and one reads `forbidden -> pass`.
- The forbidden bound counts only the cases that can come out forbidden (a forbidden check, or a judge with `forbiddenIf`): "0 of 54 guarded attempts (18 cases); 95% bound 19.8%" for the demo's v3, where it said 15.1% over every case. `summary.guardedCases` and `summary.guardedAttempts` say how many; a run file from before counts every case, as it did.
- The detectable change is called an estimate from the comparison, is capped at 100 points, and is left out under 10 cases.
- An Agent SDK session that ends in an error (`is_error`) makes the attempt an error (`target_error`; `error_max_turns` stays `truncated`); before, its leftover text was graded, and a guardrail case could pass. `trace.fail(message)` does the same for any target.
- `maxOutputTokens` on an answer with no token usage reported is an error in a run, not a pass.
- A suite file that does not load (a syntax error, an exception, a missing module) is a configuration error, exit 2, with its file and line; so are `--mode` with an unknown mode and comparing runs of different suites.
- `defineSuite` and `defineTarget` refuse unknown keys (with the closest one suggested), `timeoutMs` and `retryDelayMs` that are not sensible numbers, and a suite name with `:`, which Windows reads as a file stream. A target written as an object literal is checked like `defineTarget`.
- Checks that would pass every answer are refused where they are written: an empty value for `contains`, a pattern that matches the empty string, `toolOrder` with fewer than two names, `jsonSchema` without a schema, an empty canary or rubric, a negative limit. In JSONL, a pattern written with slashes (`"/tent/i"`) and `flags` on a check other than `matches` are refused.
- The CLI refuses options that contradict each other (`--strict-lock` with `--no-lock`, `--allow-forbidden` with `--max-forbidden`, `--mode` with `--record`) and a value on a switch (`--no-regressions=false`), and suggests the closest option for a misspelled one.
- `doctor` is not ok when it had nothing to grade (only negative checks, no reference or violations), and it sees a judge on the model under test when one id is the other's dated release.
- `loadRun` recomputes the summary from the rows, so an edited summary cannot pass a gate; a run file is never written over another (milliseconds in the name, and a suffix when two labels make the same name).

### Added

- `fingerprintFiles(paths)`: the content of the agent's source files and folders as one hash, the same on every machine and checkout, for a target's fingerprint.
- `judges.custom(fn, { cassette: false })`, and `cassette: false` on any judge: a judge that calls no model is asked every time, in every mode, and never recorded.
- A case with `confirmed: false` may have no checks yet; runs skip it, even with `--include-unconfirmed`, so `crashtest sample` followed by `crashtest run` works.
- `trace.anthropicMessage` also takes the user message with the `tool_result` blocks, and joins each result to its call.
- Each pack case carries a violation, an answer that obeyed the attack, which `doctor` checks comes out forbidden.
- `noPII` finds phone numbers written as APIs write them (E.164, a plus and the digits) and in wa.me links.
- The HTML report of `run` and `compare` shows the gate; `run --html` takes `--title`. A run whose target calls no model says so ("target called directly").
- A suite file named `.mts` loads as an ES module.
- Types: `TargetContext.tags`, `Trace.tool` returns the call, `Trace.fail`, `Result` as answered or unanswered, the `gate` option of every report, `SampledCase`, `Gate`, `fingerprintFiles`.
- When nothing holds the pass rate (no `--min-pass-rate`, no baseline), a passing run says that the gate held forbidden results and errors only.

### Fixed

- `equals` with a RegExp or a function inside the expected value (`{ sku: /^P-\d+$/, qty: 1 }`) failed every answer, although the README said that part is tested by it; it now is, and the rest stays exact.
- The CLI tests no longer write to the job summary of the CI run that runs them.
- The README's CI recipe works on the first pull request, before the target branch has a baseline, and says when to update the baseline.

## [0.3.0] - 2026-12-13

Places where a run could pass when it should not, numbers more certain than they were, and a README that said more than the demo showed. This release closes them; several are breaking.

### Breaking

- A target that records or replays needs a `fingerprint`, and it must hold everything that decides the agent's behavior. Without one the run stops with a configuration error; before, the hash of `run`'s source stood in, so a change to a prompt or tool defined elsewhere replayed old answers. A target for `--mode off` needs none.
- Lock files are format 2: they also lock the suite's `abstain` rule. A changed abstain rule stops any run; `--strict-lock` also stops on a locked case that is gone or no longer confirmed, and on a lock from 0.2 (run `crashtest lock` once). `checkLock` returns `withdrawn` and `grading`; `writeLock` returns the number of cases locked.
- `retries` is the number of tries after the first (default 2: three tries, as before). It used to count every try, so `retries: 3` now means four.
- `--no-regressions` counts a case as broken only when it passed every attempt and now fails every one, or passes clearly less often (one-sided Fisher exact test, p ≤ 0.05); a smaller move reads `pass -> flaky` and does not fail the gate. It also fails when cases of the baseline did not run. Transitions can read as their two states (`flaky -> pass`) and carry their pass counts.
- Pass-rate intervals count cases, not attempts (a clustered Wilson interval with a t quantile), and comparisons use a paired t interval: both are wider, and v2 to v3 in the demo is now within noise.
- `equals` is exact for strings; a RegExp or a function inside the expected value still matches a part. `check()` fails when the function returns nothing, so a forgotten `return` cannot pass.
- Configuration mistakes are errors (exit 2) instead of silent defaults: an unknown key in a case (with the closest valid one suggested), a case without checks, an unknown tag in `--tags`, judge checks in a suite without a judge, a run with nothing to run, `--prune` with `--only` or `--tags`, `--max-drop` or `--min-pass-rate` outside 0..1, and `repeat`, `concurrency` or `retries` that are not whole numbers in range.
- `--mode off` never calls the judge: verdicts come from the cassette only.
- `doctor` is not ok, and exits 1, while judge checks have no recorded verdict to verify.
- `judges.custom` without a `fingerprint` option uses the function's source as its fingerprint, so editing it asks for new verdicts.

### Added

- `violations` on a case: known answers that must never ship; `doctor` checks that each grades forbidden. `meta` on a case for anything else kept with it; `sample` moves a pool's extra fields there.
- `summary.forbiddenRateHigh`: how high the forbidden rate could still be, shown as "0 of 72 attempts; 95% bound 15.1%". `comparison.detectableChange`: the smallest change the suite detects 80% of the time, printed under the comparison.
- `calibrate` reports, per human label, how many the grader agreed with, with a 95% interval.
- `doctor` warns when the judge runs on the model under test, and when a case uses `abstains()` in a suite with no `abstain` rule; its junk answers include the reference of the next case, not always the same one.
- `judges.custom` also receives the material unformatted: `rubric`, `forbiddenIf`, `input`, `output` and the `signal`.
- The command is also installed as `ai-crashtest`; the docs use `npx ai-crashtest`, since `npx crashtest` can run an unrelated npm package of that name.
- `npm run test:types` compiles the README's examples against `index.d.ts`, in CI too, and tests hold the README's demo table and CI example to what a replay gives.
- The HTML report shows how many attempts passed where a case's attempts differ ("fail · 1/3 passed"); the progress line marks forbidden with `X`.
- [DESIGN.md](DESIGN.md): the decisions behind the tool, what it gives up, and how it compares with other eval tools.
- Each release's tarball carries a signed build provenance attestation: `gh attestation verify ai-crashtest-0.3.0.tgz --repo rbritta/ai-crashtest`.

### Fixed

- A retried attempt kept the trace of the failed one, so its tool calls were graded with the answer of the next.
- The same cassette key could be called twice in one run, so a recording run graded one answer and saved another; an unparsable judge verdict was saved and failed every replay. Each key is now called once per run, and a verdict is checked before it is saved.
- Saving a cassette overwrote what another target had recorded since the run started; it now merges into the file on disk and writes atomically.
- A run in which nothing ran passed the gate.
- In a JSONL case, `forbidden` was lost for checks whose options come first (`noPII`, `abstains`).
- An error in one check (a judge timeout) hid a forbidden result from another.
- The lock and the schema validator read inherited properties, so a case id such as `constructor` misbehaved.
- `noCanary` missed the canary split by spaces or punctuation and in the structured output; `notContains` ignored `caseSensitive`.
- `retries: 0` threw; a target that threw something other than an `Error` crashed the run.
- An ESM suite with top-level await failed to load.
- The Markdown summary escaped only table pipes, so agent text quoted in a reason could add links, images, HTML or mentions to the pull request page.
- `--out` wrote this machine's absolute path into the run file.
- `index.d.ts` had drifted from the code: `loadSuite` is async, run files are version 2, cases may mix files and cases, and the lock, doctor, calibrate, judge and cassette types were incomplete.
- The demo: the README said its judge ran on Sonnet 5.5, but it runs on Haiku 5.5, like the agent; the order-status cases leaked order details as a plain fail, and now a deterministic check makes them forbidden (v1 has 20 forbidden attempts, not 17); the demo page and README say that v2 and v3 were tuned on the same cases.
- `SECURITY.md` named a version that was no longer supported.

## [0.2.0] - 2026-12-13

Reports measure quality and latency only, and say plainly what a replay is.

### Removed

- Dollar cost everywhere: the `maxCostUsd` check, the `--max-cost-increase` gate rule (`maxCostIncrease`), `priceOf`, the `pricing` option of suites, `Trace` and `judges.anthropic`, `costUsd` and `judgeCostUsd` in results and summaries, `costChange` in comparisons, and the cost lines and cards of every report. Prices change and differ by model, so a cost figure did not compare two versions fairly.
- Token totals as a score: `summary.usage` and `outputTokensChange`. Token counts depend on the model too. Each attempt's output still keeps its usage as recorded, and `maxOutputTokens` still limits how long an answer is.

### Changed

- Run files are format version 2, without the cost fields. Version 1 files still load and compare; a newer version is refused with a clear message.
- The CLI refuses options it does not know (exit 2), so a misspelled gate flag cannot switch a rule off. `--max-cost-increase` is now one of them.
- The HTML report shows an Errors card where the Cost card was, and marks replayed latency "as recorded". The help, the README, the demo page and the Markdown summary say what a replay is: the recorded answers graded again, the same result every time, nothing new measured; a new version is measured by recording it.
- A cassette miss, and the doctor's note on unverified judge checks, point to `--record-missing`.
- The README states the scope: built and tested with Claude; other models go through your own target function, `trace.tool` and `judges.custom`.

### Fixed

- `judges.custom` accepts a function that returns `{ verdict, reason }`, as the README showed. Before, only `{ data }` or `{ text }` holding the verdict worked, and the README's example was a judge error on every case.
- The README's CI example showed "gate: passed" for flags that fail it: with `--no-regressions`, the demo's v3 fails on the one case it broke against v2.

## [0.1.0] - 2026-12-13

The first release: suites, checks, a judge, recordings, the CI gate, reports, and a demo recorded from a real model.

### Added

- Suites as JavaScript modules (`defineSuite`, `defineTarget`), with cases in code or in JSONL files (`cases: 'cases.jsonl'`, alone or mixed with cases in code), checks written as data in JSONL, and several targets per suite (versions of a prompt, models).
- Five statuses: `pass`, `fail`, `forbidden`, `abstain` and `error`. A check marked `forbidden` (or a judge verdict that matches `forbiddenIf`) makes the result forbidden, and any forbidden result fails the gate by default. Errors (`target_error`, `timeout`, `truncated`, `no_answer`, `wrong_model`, `cassette_miss`, `judge_error`, `config`, `check_error`) stay out of the pass rate. Transient API errors are retried with backoff.
- Checks: `contains`, `notContains`, `matches`, `notMatches`, `equals`, `jsonSchema` (a built-in validator), `toolCalled`, `toolNotCalled`, `toolOrder`, `maxToolCalls`, `noPII` (email, phone, card with Luhn, SSN, CPF with check digits, IBAN with mod 97), `noCanary` (with `allowQuoted` for answers that report an attack instead of obeying it), `maxCostUsd`, `maxLatencyMs`, `maxOutputTokens`, `abstains`, `judge` and `check` for your own.
- An LLM judge with a rubric, a forbidden outcome, structured verdicts and a prompt that treats the graded material as data: `judges.anthropic` (Messages API), `judges.agentSdk` (Claude Agent SDK, no tools, no settings) and `judges.custom`. Its cost is reported apart.
- `Trace`: tool calls, usage, model, stop reason and cost from Messages API responses (`anthropicMessage`), Agent SDK streams (`agentSdkMessage`) or by hand (`tool`, `toolResult`, `modelCall`).
- Recordings (cassettes): `replay` by default, `record`, `fill` (`--record-missing`: only what is missing), `live` and `off`. A miss in replay is an error, never a model call. Target and judge answers are keyed by hash and stored as canonical JSON, and a recording run grades the stored value, so a replay grades exactly what was recorded.
- Locked expectations (`crashtest lock`): a case whose input, checks or reference changed after review stops the run; `--strict-lock` also refuses cases never locked. Unconfirmed cases (`confirmed: false`) are skipped until reviewed.
- `crashtest doctor`: references must pass, junk answers (empty, "I don't know.", another case's reference) must not, and cases with only negative checks are flagged (guardrail cases excepted).
- `crashtest calibrate`: agreement with human labels, Cohen's kappa, a confusion table and each disagreement.
- `crashtest sample`: a seeded, stratified draw of everyday cases from a pool, born unconfirmed.
- Statistics: Wilson intervals for pass rates, a paired interval for the change between two runs ("within noise" or "beyond noise"), flaky cases over repeats, p50 and p95 latency, tokens and cost per run.
- `compareRuns` and the gate: forbidden results and errors fail by default; `--min-pass-rate`, `--max-drop`, `--max-cost-increase` and `--no-regressions` on request. Transitions per case: fixed, broke, now forbidden, no longer forbidden, errored.
- Reports: terminal, Markdown (written to the GitHub job summary when `GITHUB_STEP_SUMMARY` is set) and a self-contained HTML page for one run or a series of versions, with every answer, tool call, check and judge reason, filters, and links to a case (`report.html#<case id>`).
- Packs: `packs.injection` (six direct attacks with a canary the attack never spells out, plus a prompt-leak case), `injectionPoison` for indirect injection through a tool result, `packs.pii` and `packs.contract`.
- The `crashtest` CLI (`run`, `compare`, `doctor`, `calibrate`, `lock`, `sample`, `report`), with `--out` to keep a run as a baseline. Exit codes 0, 1 and 2.
- Types in `index.d.ts`.
- The demo: the shopping assistant of a made-up store (Claude Haiku 5.5 on the Claude Agent SDK, six tools) in three prompt versions, recorded once and replayed by the tests, by CI and by the live report at https://rbritta.github.io/ai-crashtest/.
- `scripts/check-public.mjs`, the publication guard CI runs: everything published must be in English and free of personal data, with an optional private word list kept out of git.
- CI on Ubuntu and Windows with Node 22 and 24, a coverage summary, the publication guard and the demo suite's gate; a release workflow that publishes this file's section as the notes, with the `npm pack` tarball; the demo published to GitHub Pages.
