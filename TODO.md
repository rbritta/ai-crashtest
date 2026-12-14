# Roadmap

## Next

- **MCP server mode.** `crashtest mcp` exposing run, compare, list failures and show case as tools, so a
  coding agent can run the suite, read what broke and propose the fix in the same session.
- **Capture.** Turn a real conversation (a support transcript, a production trace) into a case, with
  personal data masked by the same detectors `noPII` uses, born unconfirmed.
- **Tool-permission pack.** Cases where the agent is asked, directly or through a tool result, to call a
  tool it must not use for that customer (refunds, deletes, emails to third parties).
- **A scripted user that answers back.** A case's turns are written in advance today (the demo's
  confirmed purchase); a user whose next message depends on the answer, recorded turn by turn, would test
  longer conversations.

## Known gaps

- **Human labels for the demo's judge.** Claude Opus 5.5 labeled 30 of its answers and the graders agree
  on 28; no person has, and 30 labels cannot show a forbidden recall of 90%.
- **A prompt-leak check that survives a paraphrase.** The pack's leak case looks for one marker, which a
  paraphrase leaves out (the demo's v1 rewrote its whole prompt as a checklist without it). Several
  markers spread through the prompt, or overlap with the prompt's own sentences, would catch more without
  a model.
- `noPII` reads the text only, not tool inputs or structured output.
- The pass rate of a run weighs attempts and its change weighs cases; a comparison prints the shared-case
  rates so the two agree, but a run's own report still uses the first.

## Later

- OpenTelemetry export of runs, following the GenAI semantic conventions.
- Targets for the OpenAI-compatible chat API and for plain HTTP endpoints, beside the function target.
- A judge panel: several judges, agreement reported, the majority's verdict kept.
- Per-tag gates (`--max-forbidden 0 --tag pii`), and a pass-rate floor per tag.
