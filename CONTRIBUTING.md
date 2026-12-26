# Contributing to EstraFlow

Thanks for helping! Bug reports, connector requests, docs fixes and code are all welcome.

## Before you start
- For anything larger than a small fix, open an issue first so we can agree on the approach.
- Be kind and constructive: see the [Code of Conduct](CODE_OF_CONDUCT.md).
- Found a security problem? Do not open an issue; follow [SECURITY.md](SECURITY.md).

## Develop locally
See "Run it locally" in the [README](README.md). Run the tests for the packages you change:

```bash
npm test -w @estraflow/core
npm test -w @estraflow/worker
npm test -w @estraflow/api
npm run typecheck --workspaces --if-present
```

## Pull requests
- Keep each pull request focused, with tests for what you change.
- Write user-facing text in plain English: short sentences, no jargon.
- Dependencies must be permissively licensed (MIT, Apache-2.0, BSD, ISC).

## Contributor Licence Agreement (CLA)
EstraFlow is licensed under the AGPL-3.0 and is also offered under a commercial licence. To make that
possible, every contributor agrees to the [Contributor Licence Agreement](CLA.md) before their first
pull request is merged. You keep the copyright to your contribution; the CLA lets Specmatics Technologies
Private Limited (the maintainer) license it under the AGPL and under commercial terms. Tick the CLA box in the pull request template to agree.
