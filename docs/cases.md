# Cases from traffic, and held-out cases

Back to the [README](../README.md).

## Everyday cases

A suite built only from failures cannot show a regression on the ordinary questions or a false alarm. Draw a seeded, stratified sample from real traffic:

```sh
npx ai-crashtest sample traffic.jsonl --n 60 --seed 7 --by intent --out crashtest/everyday.jsonl
```

Every drawn case comes out `confirmed: false`, with no checks, and runs skip it until a person has written its checks, reviewed them and set `confirmed: true` (`--include-unconfirmed` scores the unconfirmed cases that have checks). Fields of the pool that are not case keys (the intent, the channel, the date) move under `meta`.

## Held-out cases

A prompt tuned on the suite's failures will pass them; that shows the fixes held, not that the agent got better at what nobody tuned for. Keep some cases out of the tuning: tag them (`tags: ['held-out']`), do not read their failures while you change the prompt, and look at them (`--tags held-out`) when you decide. The demo has nine, written after v3 was final, with no prompt changed after their answers were read: v1 passes 56% of them, v2 93% and v3 93% (see [What it catches](../README.md#what-it-catches)).
