# CLI

Back to the [README](../README.md).

```text
ai-crashtest run <suite.js> [options]          run a suite against one target
ai-crashtest compare <base.json> <new.json>    compare two runs of a suite
ai-crashtest doctor <suite.js> [--only <ids>] [--record-missing]
                                               test the graders on known-good, forbidden and junk answers
ai-crashtest calibrate <suite.js> <labels.jsonl> [--min-kappa <0..1>] [--min-forbidden-recall <0..1>]
                                               measure the grading against human labels
ai-crashtest lock <suite.js> [--check]         freeze the reviewed expectations
ai-crashtest sample <pool.jsonl> --n 60 --seed 7 [--by field] --out <cases.jsonl>
                                               draw everyday cases, unconfirmed, from a pool
ai-crashtest report <run.json> [<run2.json> ...] --html <file> [--title <text>]
```

Run options: `--target`, `--label`, `--record`, `--record-missing`, `--live`, `--mode`, `--repeat`, `--concurrency`, `--only`, `--tags`, `--include-unconfirmed`, `--strict-lock`, `--no-lock`, `--prune`, `--baseline`, `--out`, `--md`, `--html` (with `--title`), `--json`, `--no-save`, and the gate flags ([In CI](../README.md#in-ci)). Options that contradict each other (`--strict-lock` and `--no-lock`, `--mode` and `--record`) are refused, and so are a value on a switch (`--no-regressions=false`), an option the command does not use (`doctor --no-regressions`), a file too many, and `--prune` on a run that does not record: a gate rule is never resolved by a guess. `--baseline` is read before the run, so a misspelled path stops a paid recording before it starts; without one, `--no-regressions` and `--max-drop` have nothing to compare with, and the run says so. `ai-crashtest --help` explains each. Runs are saved under `.crashtest/runs/` next to the suite; `--out` writes a copy without this machine's path in it, for a baseline to commit.

A lock stops a run when a locked case was edited. A replay that would grade fewer attempts of a case than its recording holds (`--repeat 1` on a suite recorded at 3) says so, since an attempt left unread could be a forbidden one; with `--strict-lock` it stops. `--strict-lock`, for CI, also stops it when a confirmed case was never locked, a locked case is gone or no longer confirmed, or the lock predates locking the abstain rule or the judge (a lock from before 0.4: run `ai-crashtest lock` once); `lock --check` lists each of these and exits 1 when there is any. `doctor` exits 1 when the graders are not sound or not verified yet, and `calibrate` when it is below its bar. A suite file that does not load (a syntax error, an exception, a missing module) is a configuration error, exit 2, with its file and line; `CRASHTEST_DEBUG=1` prints the stack of any error.

Everything the CLI does is also a function: `runSuite`, `compareRuns`, `evaluateGate`, `doctor`, `calibrate`, `calibrationGate`, `sampleCases`, `writeLock`, `checkLock`, and the reports under `reports`. Types are in [index.d.ts](../index.d.ts), and CI compiles the examples of the README against them.
