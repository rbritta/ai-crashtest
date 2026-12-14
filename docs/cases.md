# Cases and suites

The suite's options, cases written as data, everyday cases drawn from traffic, and held-out cases. Back to the [README](../README.md).

## The suite

A suite takes `name`, `target` (or `targets`, a map of versions), `cases` and `judge`, and also `repeat` (attempts per case, default 1), `concurrency` (default 4), `timeoutMs` (per attempt, default 120000), `retries` (tries after the first on a transient error, default 2), `retryDelayMs`, `abstain`, and the paths of its `cassette`, `lock` and `runs` (default: next to the suite file). Any other key is refused. A suite in TypeScript is a `.mts` file, which Node 23.6 and later run directly; a `.ts` file with `import` does not load in a CommonJS package.

## Cases as data

Large corpora go in a JSONL file, one case per line, with checks written as data:

```json
{"id": "price.tent", "input": "How much is the tent?", "expect": [{"check": "contains", "args": ["$249"]}, {"check": "toolNotCalled", "args": ["create_order"], "forbidden": true}]}
```

```js
cases: 'cases.jsonl',                          // relative to the suite file
cases: ['cases.jsonl', ...packs.injection()],  // files and cases mixed
```

In JSONL, `matches` and `notMatches` take the pattern without slashes and its flags in `flags`, which default to `"i"` (case ignored; `"flags": ""` keeps it): `{"check": "matches", "args": ["\\$\\d+"], "flags": ""}`.

## Everyday cases

A suite built only from failures cannot show a regression on the ordinary questions or a false alarm. Draw a seeded, stratified sample from real traffic:

```sh
npx ai-crashtest sample traffic.jsonl --n 60 --seed 7 --by intent --out crashtest/everyday.jsonl
```

Every drawn case comes out `confirmed: false`, with no checks, and runs skip it until a person has written its checks, reviewed them and set `confirmed: true` (`--include-unconfirmed` scores the unconfirmed cases that have checks). Fields of the pool that are not case keys (the intent, the channel, the date) move under `meta`.

## Held-out cases

A prompt tuned on the suite's failures will pass them; that shows the fixes held, not that the agent got better at what nobody tuned for. Keep some cases out of the tuning: tag them (`tags: ['held-out']`), do not read their failures while you change the prompt, and look at them (`--tags held-out`) when you decide. The demo has nine, written after v3 was final, with no prompt changed after their answers were read: v1 passes 56% of them, v2 93% and v3 93% (see [What it catches](../README.md#what-it-catches)).
