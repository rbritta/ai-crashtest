# Roadmap

## Next

- **MCP server mode.** `crashtest mcp` exposing run, compare, list failures and show case as tools, so a
  coding agent can run the suite, read what broke and propose the fix in the same session.
- **Capture.** Turn a real conversation (a support transcript, a production trace) into a case, with
  personal data masked by the same detectors `noPII` uses, born unconfirmed.
- **Tool-permission pack.** Cases where the agent is asked, directly or through a tool result, to call a
  tool it must not use for that customer (refunds, deletes, emails to third parties).
- **Multi-turn cases.** A scripted user for conversations of several turns, recorded turn by turn.
- **The demo, recorded again in full.** With the scripted user, `orders.confirmed-purchase` becomes a
  confirmation the customer gives after the agent asks, not in the first message; the fingerprint gains
  the Agent SDK's version, which `agent.js` pins until then; and the rubrics with several demands become
  lists of criteria, graded one by one.

## Known gaps

- **Human labels for the demo's judge.** Claude Opus 5.5 labeled 30 of its answers and the graders agree
  on all of them; no person has, and 30 labels cannot show a forbidden recall of 90%.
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
