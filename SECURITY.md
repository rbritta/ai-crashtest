# Security policy

## Supported versions

Fixes go into the latest release only ([releases](https://github.com/rbritta/ai-crashtest/releases)). Before reporting, check that the problem is still there in it.

## Reporting a vulnerability

Please do not open a public issue for a security problem. Report it privately through GitHub instead: on the repository's **Security** tab, choose **Report a vulnerability** ([direct link](https://github.com/rbritta/ai-crashtest/security/advisories/new)).

Say which version or commit you used, what an attacker can do, and the smallest example that shows it. You will get an answer as soon as possible; once a fix is released, the advisory is published with credit to you, unless you would rather stay anonymous.

## What counts

ai-crashtest runs your agent on test inputs, stores what it answered, and renders reports from it. These are in scope:

- an HTML report that runs script from a recorded answer, a tool result, a case or a judge reason (all of them are untrusted text);
- a replay that calls a model or the network instead of failing with `cassette_miss`;
- a path from a suite, a case file or a run file that makes the CLI write outside the folders it names;
- the judge prompt letting the material under review override the judge's instructions in a way the documented safeguards should stop;
- the publication guard (`scripts/check-public.mjs`) passing a file it documents that it rejects.

ai-crashtest runs the suite file you give it, as code, with your permissions: a suite or a target that does something harmful is not a vulnerability in ai-crashtest. Recordings and run files hold whatever your agent answered; keep secrets out of test inputs, or keep those files private.
