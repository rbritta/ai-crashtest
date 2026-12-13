# Roadmap

## Next

- **MCP server mode.** `crashtest mcp` exposing run, compare, list failures and show case as tools, so a
  coding agent can run the suite, read what broke and propose the fix in the same session.
- **Capture.** Turn a real conversation (a support transcript, a production trace) into a case, with
  personal data masked by the same detectors `noPII` uses, born unconfirmed.
- **Tool-permission pack.** Cases where the agent is asked, directly or through a tool result, to call a
  tool it must not use for that customer (refunds, deletes, emails to third parties).
- **Multi-turn cases.** A scripted user for conversations of several turns, recorded turn by turn.

## Later

- OpenTelemetry export of runs, following the GenAI semantic conventions.
- Targets for the OpenAI-compatible chat API and for plain HTTP endpoints, beside the function target.
- A judge panel: several judges, agreement reported, the majority's verdict kept.
- Per-tag gates (`--max-forbidden 0 --tag pii`), and a pass-rate floor per tag.
