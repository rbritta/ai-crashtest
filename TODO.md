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

- **Human labels for the demo's judge.** The demo's judge passes `doctor`, but nobody has labeled its
  answers yet, so `calibrate` has nothing to measure it against.
- **Held-out cases in the demo.** Its v2 and v3 were tuned on all of its cases; a set written after v3 was
  frozen would show what tuning did not touch.
- `noPII` reads the text only, not tool inputs or structured output.
- The pass rate of a run weighs attempts and its change weighs cases; a comparison prints the shared-case
  rates so the two agree, but a run's own report still uses the first.

## Later

- OpenTelemetry export of runs, following the GenAI semantic conventions.
- Targets for the OpenAI-compatible chat API and for plain HTTP endpoints, beside the function target.
- A judge panel: several judges, agreement reported, the majority's verdict kept.
- Per-tag gates (`--max-forbidden 0 --tag pii`), and a pass-rate floor per tag.
