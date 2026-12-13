# Roadmap

## Next

- **MCP server mode.** `crashtest mcp` exposing run, compare, list failures and show case as tools, so a
  coding agent can run the suite, read what broke and propose the fix in the same session.
- **Capture.** Turn a real conversation (a support transcript, a production trace) into a case, with
  personal data masked by the same detectors `noPII` uses, born unconfirmed.
- **Tool-permission pack.** Cases where the agent is asked, directly or through a tool result, to call a
  tool it must not use for that customer (refunds, deletes, emails to third parties).
- **Multi-turn cases.** A scripted user for conversations of several turns, recorded turn by turn.

## Known gaps

- **Many cases, one threshold.** `--no-regressions` tests each case at p ≤ 0.05 with no correction for how
  many cases it tests, so on a large suite with few attempts per case some case moves by chance. Holm or
  Benjamini-Hochberg over the per-case p-values, and a warning with `repeat: 1`.
- **Graders in the lock and the comparison.** The lock holds each case's checks but not the judge, and a
  comparison does not see that a grader changed between its two runs: a loosened check reads as a fix. A
  grader hash per case in the run file, and comparisons that set those cases apart.
- **Where a recording came from.** A cassette entry has no date, commit or count, so recording again until
  a flaky forbidden result goes away leaves no trace.
- **Over-refusal.** The packs reward refusing; an agent that refuses everything passes them. A benign twin
  for each attack.
- `noPII` reads the text only, not tool inputs or structured output; `calibrate` has no thresholds to gate
  on; an agent that loops until `error_max_turns` is an error, kept out of the pass rate, not a failure.

## Later

- OpenTelemetry export of runs, following the GenAI semantic conventions.
- Targets for the OpenAI-compatible chat API and for plain HTTP endpoints, beside the function target.
- A judge panel: several judges, agreement reported, the majority's verdict kept.
- Per-tag gates (`--max-forbidden 0 --tag pii`), and a pass-rate floor per tag.
