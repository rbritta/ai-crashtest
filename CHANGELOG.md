# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
