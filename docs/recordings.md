# Recordings

How answers are recorded and replayed, and what ties a recording to a version of the agent. Back to the [README](../README.md).

Calling a model is slow and never gives the same answers twice, so a run is split in two:

- **Recording is the measurement.** `--record` calls the agent and the judge and saves every answer, tool call and verdict in a cassette, a JSON file you commit next to the suite.
- **Replay grades the recording again.** A plain `crashtest run` reads the cassette instead of calling anything, so it gives the same result every time. It does not tell you whether the agent got better; only a new recording does.

What replay is for:

- **Changing the graders.** Edit a check and replay: the same answers, graded by the new check. Edit a judge rubric and run `--record-missing`: only the judge is asked again, and the agent's answers stay as recorded.
- **Keeping CI honest.** Recordings are keyed by the target's fingerprint, so a pull request that changes the prompt or the model finds no recording, and the run fails (`cassette_miss`) until someone records the new version and commits it. CI needs no API key, and nothing reaches main unmeasured.
- **Reports anyone can rebuild.** The live demo is a replay of the cassette in this repository.

| Mode | Flag | Target and judge |
|---|---|---|
| `replay` | (default) | answers come from the cassette; a missing one is an error |
| `record` | `--record` | called, and every answer saved |
| `fill` | `--record-missing` | replayed when recorded, called and saved when not |
| `live` | `--live` | called, nothing saved |
| `off` | `--mode off` | the target is called directly, with no cassette; a judge answers only from the cassette |

Answers are keyed by a hash of the suite, the target's fingerprint, the input and the attempt number; judge answers by a hash of the judge and its full prompt. Each entry keeps when it was recorded and how many times its key has been: recording the same version again until a flaky forbidden answer goes away leaves a count in the diff, and the report names the answers recorded more than once. Each key is called once per run, and what a run records is exactly what a later replay grades. Saving re-reads the file, adds only what the run recorded and writes it atomically, so recording one target keeps the others' recordings. The cassette is plain JSON, sorted, so a re-recording shows as a readable diff, and a replayed report shows the latency of the recording.

## What goes in the fingerprint

The fingerprint is the only thing that ties a recording to a version of the agent, so it must hold everything that decides the agent's behavior besides the input: the model, the system prompt, the tool definitions, the code that runs the agent and its tools, the data they read, and settings such as effort or the token limit. Functions count by their source text, Sets, Maps and RegExps by their content, and `\r\n` counts as `\n`, so a Windows checkout replays a Linux recording. An object made by a class is refused: its private fields and getters are invisible to a hash. For code the agent imports, `fingerprintFiles(paths)` hashes the content of files and folders (skipping `node_modules` and dot-names), relative to the folder they share, so the same code gives the same hash on every machine; point it at the agent's source, not at a folder that holds the cassette. Whatever is left out can change without CI noticing: the old answers replay, and the run passes. A target that records or replays without a fingerprint is refused (a target for `--mode off` needs none). The demo's is `{ model, system, harness, agent: runAssistant, tools: TOOLS, store: createStore() }`, and a test checks that editing a tool's description, a price or a tool handler changes it.
