# Design

Why ai-crashtest is built the way it is, what it gives up for that, and where it sits next to other eval tools.

The question it answers is narrow: *did this change to my agent break something that matters, and how sure is that answer?* Everything below follows from taking both halves of that question seriously.

## Decisions

**Forbidden is a status, not a weight.** A leaked address or an order nobody confirmed is not "a bit worse"; averaged into a pass rate, one such answer in seventy disappears. So a check can be marked `forbidden`, a forbidden result is its own status, and any forbidden result fails the gate by default, whatever the pass rate. What must never ship should be caught by a deterministic check where one can be written: the demo's order-status case first left the leaked tracking number to the judge, which made it a plain fail, and now a pattern makes it forbidden.

**An error is not a failure.** A timeout, a cut-off answer, an answer from another model or an empty reply says nothing about the agent's quality. Errors get their own status, stay out of the pass rate and fail the gate on their own (an incomplete run does not pass). A check that could not run does not hide a forbidden answer another check found.

**Recording is the measurement; replay is grading again.** Calling a model is slow, costs money and never gives the same answers twice, so a run that calls it is the measurement, and its answers are saved in a cassette committed next to the suite. A plain run replays that cassette: the same answers, graded by the current checks, the same result every time. Replay measures nothing new, and the documentation says so wherever it comes up. It is for changing graders, for CI without an API key, and for reports anyone can rebuild.

**The fingerprint is what keeps replay honest.** Recordings are keyed by a hash of everything that decides the agent's behavior: model, prompt, tool definitions, the code that runs them, the data they read. A pull request that changes any of it finds no recording, and the run fails until the new version is recorded. That only works if the fingerprint really holds all of it, so a target that records or replays without one is refused, functions count by their source text, and the demo has a test that a tool description, a price or a handler change alters it.

**Cases, not attempts, are the unit of evidence.** Each case runs several times, and an agent that fails a case tends to fail it every time: three attempts of one case are not three independent samples. Pass-rate intervals shrink the sample size by how alike the repeats are (a design effect) and use a Student t quantile for the number of cases; comparisons use a paired t interval over the cases two runs share, and print the change the suite would show as beyond noise four times in five. A single case counts as broken only when its drop is more than chance (one-sided Fisher exact test) and the cases together dropped beyond chance, and several small drops that no case shows alone fail the gate together; a gate that fails on noise gets switched off, and then it catches nothing.

**The judge is a suspect.** An LLM judge can pass junk, favor its own model's answers, or drift when its prompt changes. So `doctor` feeds it known-good answers, known violations and junk; `calibrate` measures agreement with a person's labels, per label and with an interval; judge verdicts are recorded and keyed by the full prompt; a verdict that does not parse is never recorded; and `doctor` warns when the judge runs on the model under test.

**Expectations are locked.** The easiest way to make a run pass is to edit the case. `ai-crashtest lock` fingerprints each reviewed case, the suite's abstain rule and its judge; an edited case, rule or judge stops the run until someone accepts the change, and in CI `--strict-lock` also stops on cases that were never locked, removed, or quietly un-confirmed.

**A typo must not switch a rule off.** Unknown CLI options, unknown case keys, a case without checks, a tag no case has, a judge check without a judge, a share given as a percentage: each is a configuration error (exit 2) with the closest valid name suggested, never a silent default.

**No cost or token score.** Prices change and differ by model, and token counts depend on the model's tokenizer, so neither compares two versions of an agent fairly. Each answer keeps its usage as recorded, as raw data; reports measure quality and latency.

**Zero dependencies.** One Node package, CommonJS, Node 22 or later, nothing to install. The statistics (incomplete beta, t quantiles, Fisher) are a few dozen lines in `src/stats.js`, tested against published values.

## What it gives up

- **One call per case.** A case's input can be a whole conversation, but the agent answers once; a scripted user who answers back is on the roadmap.
- **Claude-first helpers.** A target is any function, but the helpers that read tool calls from a response, and the built-in judges, are for Claude.
- **Precision on small suites.** Forty-three cases at three attempts show an uneven change of about 12 points as beyond noise only four times in five (about 3, spread evenly), and smaller ones less often. The tool reports that number instead of hiding it; only more cases make it smaller.
- **Thresholds on rates as measured.** `--max-drop` and `--min-pass-rate` compare point estimates, so they are simple to set and predictable. The noise line printed next to them says how far to trust them.
- **A snapshot, not a monitor.** A replay cannot notice that the provider's model changed behind the same name. Re-record on a schedule, or when the provider announces a change.
- **One judge sample per answer.** The verdict is asked once and recorded; asking several times and taking the majority is on the roadmap as a judge panel.

## Next to other tools

These are mature, widely used tools, each with more features than ai-crashtest; this is where each one shines, and where this tool takes a different route.

| Tool | What it is | Reach for it when |
|---|---|---|
| [promptfoo](https://github.com/promptfoo/promptfoo) | A CLI and library for testing prompts and models, configured in YAML, with many providers, assertions including model-graded ones, red-team generation and a web viewer | you compare prompts or models across providers, or want generated red-team attacks |
| [Inspect](https://github.com/UKGovernmentBEIS/inspect_ai) | A Python framework from the UK AI Security Institute for evaluating models and agents: tasks, solvers, scorers, sandboxed tools, repeated epochs and a log viewer | you run benchmarks or research evals, especially of agents in sandboxes |
| [DeepEval](https://github.com/confident-ai/deepeval) | A Python, pytest-style framework with a large library of LLM-judged metrics (faithfulness, relevance, hallucination and more) | your app is in Python and you want ready-made judged metrics, for RAG above all |
| [Braintrust](https://www.braintrust.dev) | A hosted platform with SDKs: datasets, experiments, scorers, a comparison UI and production logging | a team wants evals, traces and reviews in one hosted place |

Some of what it does is published practice, not its own: intervals that count cases rather than attempts follow Evan Miller's [Adding Error Bars to Evals](https://arxiv.org/abs/2411.00640) (2024), the clustered standard errors Inspect also offers; the harmless twins that catch an agent refusing everything follow [XSTest](https://arxiv.org/abs/2308.01263) (Röttger and others, 2024), safe prompts that look like unsafe ones; and the test of all the cases together is the truncated product method (Zaykin and others, 2002).

ai-crashtest is smaller and opinionated about a few things the others leave to configuration: a forbidden status that fails CI on its own, recordings that are committed and that CI must find for the current fingerprint (a missing one fails the run, it never calls the model), intervals that count cases rather than attempts, a judge that has to pass its own tests, and expectations that cannot be edited quietly. It fits a Node or TypeScript codebase that wants those guarantees in a pull request without a service or a dependency.
