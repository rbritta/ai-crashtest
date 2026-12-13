# Contributing to ai-crashtest

Thanks for helping. Bug reports, fixes, new checks and new packs are all welcome. For a large change, open an issue first so we can agree on the shape before you write the code; the [roadmap](TODO.md) lists what is already planned.

## Set up

You need Node 22 or newer. There is nothing to install: the package has no dependencies, runtime or dev. The two tools not kept in the repository are fetched with npx at a pinned version: TypeScript, which `npm run test:types` uses to compile the README's examples against `index.d.ts`, and ESLint, which `npm run lint` runs with the rules in `eslint.config.mjs`.

```sh
git clone https://github.com/rbritta/ai-crashtest.git
cd ai-crashtest
npm test
```

## Run the tests

```sh
npm test                # everything, offline, in a few seconds
npm run test:coverage   # the same, with a coverage summary of src/
npm run test:types      # index.d.ts against the README's examples (fetches TypeScript)
npm run lint            # ESLint's recommended rules (fetches ESLint)
npm run check:public    # the publication guard, as CI runs it
```

The tests never call a model and never touch the network: `test/helpers.js` replaces `fetch` with one that throws, and every target and judge in the tests is a plain function. They write only to temp folders. `test/readme.test.js` holds the README to the code: its demo numbers and CI output must be what a replay gives, and its quick-start suite must load. When a change moves a number the README shows, update the README in the same commit.

## Run the demo

```sh
npm run demo            # builds demo/index.html from the recordings and opens it
npm run build:demo      # only builds it, as pages.yml does
```

The demo is the report of `examples/store-agent`, replayed from `examples/store-agent/cassettes/store-agent.json`. Building it calls no model. Re-recording it does, with Claude Haiku 5.5: see the top of `examples/store-agent/agent.js`.

## The publication guard

`npm run check:public` reads every file git would publish, the file paths and the commit messages, and fails on anything that is not English or that looks like personal data: accented letters, common Portuguese words, drive-letter paths, email addresses outside the reserved example domains, and phone, card, SSN, CPF or IBAN numbers other than the documented test values. Keep examples made up: people at `example.com`, phones in the 555-01xx range, the test card 4111 1111 1111 1111.

It also reads an optional private word list that is never committed: `.local/private-words.txt` (ignored by git), or the file `CRASHTEST_PRIVATE_WORDS` names. Put there the names, places and products that must never appear in a public commit of yours.

## Commits

One logical change per commit, with a message that says in plain English what changed and why it matters, in one short line (more below it when needed). A release commit starts with the version, as in `0.3.0: ...`.

## Pull requests

A pull request needs:

- tests for the new behavior, and, for a bug fix, a test that fails without the fix;
- `npm test`, `npm run test:types`, `npm run lint` and `npm run check:public` passing;
- a line in `CHANGELOG.md` under `Unreleased`;
- the README, `AGENTS.md`, `docs/` and `index.d.ts` updated when the API, the CLI, the file formats or the behavior change;
- no dependency.

[AGENTS.md](AGENTS.md) lists the invariants the code keeps (tests never call a model, a replay never falls through to a live call, an error never counts as a fail); they apply to people too.

## Releases

For maintainers: move the `Unreleased` notes into a new dated section of `CHANGELOG.md`, bump `version` in `package.json`, commit, then tag `vX.Y.Z` and push the tag. `release.yml` runs the tests and the guard and creates the GitHub Release with that section as its notes and the `npm pack` tarball attached, with a signed build provenance attestation of the tarball. Nothing is published to npm.
