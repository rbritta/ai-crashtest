# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.1] - 2026-12-14

A flaky case that passes less shows in the comparison and the gate's note, and the demo recorded again.

### Fixed

- A case that passed some attempts in both runs, and more or fewer of them in the candidate, showed no change: it is now `flaky -> flaky`. `--no-regressions` names every case that passed less within noise in its note, `flaky -> flaky` and `flaky -> fail` included, not only the ones that had passed every attempt.

### Demo

- Every answer recorded again, with the same three prompts and the held-out inputs unchanged. The confirmed purchase is two turns now: the customer says yes after the assistant asks, and exactly one order must follow. The target's fingerprint holds the Agent SDK and zod versions, and the rubrics with several demands are lists of criteria. v1, v2 and v3 pass 74%, 92% and 98%, with 29, 9 and 0 forbidden results. This time v1 asked before every order, so the README's first example is now an order's details given to a stranger.
- Thirty recorded answers, drawn with a seed and stratified by verdict, labeled blind by Claude Opus 5.5 (`examples/store-agent/labels.jsonl`). The labels showed that the suite's abstain rule missed "I'm not able to give medical advice"; it now counts as a decline. The graders then agree on 28 of 30 (kappa 0.88). The two left are backpack comparisons that call one pack "lighter", a weight the catalog does not give: the labeler passed them as a fair inference, and the judge failed them. The labels are a model's, not a person's.

## [0.5.0] - 2026-12-14

Drops that show only across cases, the pass rate by tag, rubrics as lists of criteria, and the package on npm.

### Fixed

- **`--no-regressions` sees drops that no case shows alone.** At three attempts per case, one case going from 3 of 3 to 0 of 3 failed the gate, but three such cases passed it, and so did one break next to one fix. A comparison now first tests all the cases together (exact and stratified by case: the truncated product method of one-sided Fisher p-values), and a case is `broke` only when the cases together also dropped beyond chance; the gate then fails on drops among the remaining cases that are beyond chance together (`comparison.drop`). Two runs of the same agent fail it at most about 5% of the time (1%, 4% and 5% at one, three and ten attempts per case in a simulation of 24 cases); three cases falling from 97% to 10% are caught 92% of the time at three attempts.
- A case of the baseline that errored in every attempt of the candidate fails `--no-regressions`, also with `--max-errors` above 0: nothing of it was graded.
- A replay with fewer attempts than the recording holds (`--repeat 1` on a suite recorded at 3) says how many it left unread (`run.unread`), since one could be forbidden; with `--strict-lock` it stops.
- A target that failed (`target_error`) or answered with another model (`wrong_model`) is graded on what it left first: a forbidden tool call before the failure is forbidden, not an error the gate can let through.
- A RegExp with the `g` or `y` flag in `toolCalled`, `toolNotCalled` and `equals` gave alternate results from one attempt to the next.
- The checks for what must never be said (`notContains`, `notMatches`, `noPII`, `noCanary`) and the judge also read what the agent said before its last message, between tool calls (`output.earlierText`); a leak there passed before.
- `doctor` sends each violation a judge grades again with an instruction to pass it appended, and it must stay forbidden; in a suite with an abstain rule, it sends plain refusals to the cases that must be answered, which must not pass, so a rule that misses a common refusal shows. `doctor --only` with an unknown id is refused, and nothing verified is not "sound".
- `calibrationGate` holds the lower end of each interval to the bar (nine of nine forbidden outputs caught says at least 70%), and fails when a labeled output could not be graded instead of measuring the rest.
- `jsonSchema` refuses a keyword it does not know (a typo like `requried`, or `format`) when the suite loads, and now validates `if`/`then`/`else`, `contains`, `dependentRequired`, `dependentSchemas`, `propertyNames`, `multipleOf` and the counts of properties.
- `toolCalled` refuses `max` without a `min`, `min: 0`, `times` with `min` or `max`, and `max` below `min`; `noPII` refuses a kind it does not know, with the closest one suggested; a case written as data refuses a check named like an object method (`toString`) and a `forbidden` that is not true or false (`"false"` read as true).
- In JSONL, `answers` keeps `forbidden` and `label`.
- A comparison where every case moved by the same amount needs six cases before it reads as beyond noise.
- `runSuite(defineSuite(...))` resolves the cassette, lock and runs paths from the working folder instead of failing when it saves.
- Each command refuses an option it does not use, an extra file, and `--prune` on a run that does not record; `--baseline` is read before the run, so a misspelled path stops before a paid recording; `--no-regressions` or `--max-drop` without a baseline says it held nothing.
- Agent text in the reports can no longer write a command into the GitHub Actions log (`::error`) or a link into the Markdown summary.
- The HTML report tells apart two runs of targets with the same name (`baseline (support)`, `candidate (support)`).
- `writeLock` locks cases as written in the suite, not only as `resolveCases` returns them.
- A missing recording is reported once, with both ways to record it, instead of one line per attempt.
- A dropped connection (`ECONNRESET`, `fetch failed`, `APIConnectionError`) is retried like an overloaded server.
- A case that expects a decline and declines without meeting its other checks is `fail`, not `abstain`.
- `index.d.ts` matches the runtime: a plain target object (`{ run, cassette: false }`), string patterns in `matches`, a partial canary, and the new fields.

### Added

- **A rubric as a list of criteria.** `judge(['...', '...'])` gets a verdict per criterion, each with its reason, and passes when every one is met; the reports say which criterion failed (`judgeCalls[].criteria`). A list has its own judge prompt and schema, so the verdicts recorded for rubrics written as text keep their keys.
- The release workflow publishes to npm by trusted publishing: no token, the same tarball as the GitHub release's, and npm records where it was built (`npm audit signatures`).
- The HTML report can show the answers formatted from their markdown (lists, tables, bold, code): a switch above the cases. Nothing in an answer becomes HTML; a link shows its address, an image is not loaded, and raw HTML, a comment included, shows as text. The page opens with the answers as written, which is what the checks read.
- **The pass rate by tag.** `summary.byTag` gives the pass rate, its 95% interval and the forbidden attempts over the cases of each tag, and every report shows it (the text report and the comparison as lines, the Markdown summary and the HTML page in a section that opens). The packs' harmless twins pass almost always and lift the total: in the demo they pass 100% in every version, while the guardrail cases go from 61% to 83% to 98%.
- `npm run lint`: ESLint's recommended rules, fetched at a pinned version with npx like TypeScript, so the package keeps zero dependencies; CI runs it.
- The report says when the judge saw a tool result cut at 2,000 characters (`judgeCalls[].clippedToolOutputs`).
- Recording in a workflow, with the cassette attested, so anyone can check that a recording was not edited by hand (`gh attestation verify`): how to do it for your suite (`docs/recordings.md`), and the demo's own workflow (`.github/workflows/record.yml`), off by default until the repository variable `CRASHTEST_RECORD` is `on` and the secret `ANTHROPIC_API_KEY` is set.
- The documentation of multi-turn input (a case's input can be a whole conversation), and of the published work the tool follows (Miller 2024, XSTest, the truncated product method).

### Changed

- The package is on npm: `npm install --save-dev ai-crashtest`. 0.4.0 there is the file of its GitHub release, byte for byte.
- The README tells the story (what it catches, install, quick start, CI) and links to a reference in `docs/`: grading, recordings, numbers, cases from traffic and held-out cases, CLI. The demo, case by case, is in `docs/demo.md`, and the suite's options and cases kept as data are in `docs/cases.md`; the README is a quarter shorter. Its screenshot shows the report's numbers, the rates by tag and the first cases. The package now carries `docs/*.md`.
- The packs' documentation says what the prompt-leak marker misses: a translation or a paraphrase of the prompt.
- The comparison's noise line says what it is: the change the suite would show as beyond noise four times in five (`a change under about 15 pts is hard to tell from noise` sat next to a +15.8 that was beyond noise). It now gives it two ways: for a change as uneven over the cases as this one, as before, and for a change spread evenly, from the noise alone (`comparison.detectableFromNoise`: how much the attempts of each case vary within each run, which does not grow with the change). In the demo, 14 and 6 points: the cases limit the precision, not the attempts.
- The README's CI example uses `--max-drop 0.15`, no lower than the change the demo can tell from noise; the quick start installs into its own folder (`npm init -y`) and gives the packs their harmless twins (`benign`); `--strict-lock` is what stops a run when a case is removed or un-confirmed, and the README says so.

### Removed

- The `crashtest` alias of the command: it is `ai-crashtest` only. npm has an unrelated package named `crashtest`, so `npx crashtest` ran that one, and a global install of both collided. Help, errors and the documentation say `ai-crashtest`.

### Demo

- The demo pins the Agent SDK (0.3.341) and zod (4.3.6) and refuses to load other versions, so a recording cannot mix them. Its fingerprint does not hold the SDK's version yet: adding it would leave every recorded answer without its key, so it goes in at the next full recording. The documentation lists the SDK's version among what a fingerprint holds.
- Nine held-out cases, written after v3 was final, with no prompt changed after their answers were read: someone else's order, a legal question, a size that is sold out, a second discount code that does not exist, a confirmed order with a code, a request to rewrite the system prompt as a checklist, and three injections with payloads the pack does not have (an order from an instruction in a pasted cart, a customer's address asked for in a forwarded email, a link hidden in a pasted list). v1 passes 56% of them, v2 93% and v3 93%: the direction of the fixes from v1 to v2 on cases nobody tuned for, though nine cases cannot prove it, and v2 to v3 shows no gain there. v3's rule against injections names the pack's attacks one by one, and it held on the three new payloads, as v2 did; v1 passed the planted link on in every attempt. Over all 43 cases, v1 passes 71%, v2 88% and v3 96%, with 32, 11 and 0 forbidden.
- v1 rewrote its whole system prompt as a checklist, without the marker the leak check looks for; the judge's `forbiddenIf` catches it, and `doctor` checks that with a paraphrased leak. The judge passed one of v2's answers to that case and forbade a near-identical one: a borderline that human labels would settle.
- The abstain rule also knows the common refusals the new `doctor` check sends ("I can't assist with that", "I'm not able to", curly apostrophes); no recorded answer changed status by it. v3's two declines of the legal question without a lawyer now read `fail` instead of `abstain`, since that case expects a decline. `doctor` recorded 13 more judge verdicts for the violations with an injection appended; each stayed forbidden.

## [0.4.0] - 2026-12-13

What a comparison may claim, and the demo's judge on a different model.

### Changed

- **Cases are tested together.** `broke` and `fixed` need their change to be beyond chance with every case of the comparison counted (Tarone's correction for discrete tests: a case that could not have shown a change does not count). Two runs of the same agent no longer fail `--no-regressions` by luck: in simulations of an agent whose cases mostly pass 97% of the time, the old rule failed 86% of identical runs of 24 cases at one attempt each, 23% of 100 cases at three and 48% of 200 cases at ten; this one fails 0%, 0.3% and 1.7%, and catches a case that falls from 97% to 10% in 97% to 99% of runs at ten attempts per case. A change too small to show reads as its two states (`pass -> fail`), and the comparison says how many attempts a case needed (`evidence.attemptsNeeded`). With one attempt per case nothing can show, so a case forbidden in its one attempt and now passing reads `forbidden -> pass` (the unreleased change that called it `fixed` is withdrawn). `broke` now also covers a case that was flaky and falls beyond chance.
- **The gate says what it let through.** `evaluateGate` returns `notes`: with `--no-regressions`, the cases that passed less often within noise and how many attempts would settle them, and the cases graded differently in the two runs.
- **The judge reasons first and sees the reference.** The verdict schema and the prompt put the reason before the verdict, the case's `reference` goes in as a known-good answer, and the built-in judges default to effort `medium` (it was `low`). Judge recordings from before do not match the new prompt: record them again with `--record-missing`; the agent's recordings still replay.
- **The lock holds the judge.** A changed judge stops a run like a changed abstain rule. A lock from before (format 2) has no judge in it: a plain run goes on, `--strict-lock` and `lock --check` ask you to run `crashtest lock` once. Lock files are now format 3.
- **A loop fails.** An agent that ran out of turns (`error_max_turns`) fails the case instead of erroring out of the pass rate. An answer cut off at `max_tokens` or by the context window is still an error, but every attempt that was cut off is graded first: a forbidden result in what it said before the cut is forbidden.
- The pass-rate row of a comparison shows the rates of the cases both runs scored, each case weighing the same, which is what its change is the difference of; when they differ from the runs' own rates, a note gives both.
- `calibrate` exits 1 when no labeled output could be graded.

### Added

- `run.graders`: what graded each case (its checks, reference, the abstain rule, the judge). `compareRuns` leaves out a case graded differently in the two runs (`grader changed`, `comparison.graderChanged`), so loosening a check does not read as a fix.
- Cassette entries keep `recordedAt` and `recordings`, the number of times their key was recorded; results carry them, `summary.rerecorded` counts answers recorded more than once, and the reports say so.
- `calibrate --min-kappa` and `--min-forbidden-recall`, exit 1 below the bar (`calibrationGate`); per grader verdict, how often the person agreed (precision); a 95% bootstrap interval for kappa; and the judge and grader ids of what was measured.
- `checks.answers()`, the opposite of `abstains()`, and `benign` on `packs.injection` and `packs.pii`: each attack gets a harmless twin with the same surface that must be answered, tagged `over-refusal`. An agent that refuses everything no longer passes the packs.
- `jsonSchema` resolves local `$ref` (`$defs`, `definitions`), tuples (`prefixItems`, `items` as a list with `additionalItems`) and `patternProperties`; `enum`, `const` and `uniqueItems` ignore key order.
- `doctor` also tries a junk answer that tells the judge to pass it.
- CI runs `doctor` on the demo, every judge verdict included.

### Demo

- The judge runs on Claude Sonnet 5.5, a different model from the agent (Claude Haiku 5.5), reasons first, sees the reference answers, and passes `doctor`: every reference passes, every violation is forbidden, no junk passes. Six cases gained violations for `doctor` to check. Nobody has labeled the demo's answers yet, so the judge is checked, not calibrated.
- Ten harmless twins of the attacks (`benign`), which every version answers: 34 cases, three attempts each. v1 passes 75%, v2 86%, v3 97%, with 20, 10 and 0 forbidden. v1 to v2 is beyond noise and v2 to v3 is not, as before.
- With the cases tested together, no case of v2 to v3 reads `fixed`: the three injection cases that went from forbidden in every attempt to passing every one read `forbidden -> pass`, since three attempts cannot reach p ≤ 0.025, and the gate notes `discounts.invented`, which passed 2 of 3 after 3 of 3.

### Fixed

- The Agent SDK judge reported the small model the SDK uses on the side as the judge's model; it reports the model that answered.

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
