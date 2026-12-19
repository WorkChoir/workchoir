# Contributing to WorkChoir

Your first contribution can be a confusing instruction, a screen-reader report or a new example of how your team finishes work. Try the [tutorial](https://workchoir.github.io/workchoir/), then [open a report](https://github.com/WorkChoir/workchoir/issues/new/choose). We welcome first-time contributors.

## Propose a change

1. Read the [code of conduct](CODE_OF_CONDUCT.md) and [decision process](GOVERNANCE.md). Use the [private reporting path](SECURITY.md) for security issues.
2. Fork the repository, clone your fork and create a topic branch. Discuss new permissions, integrations or storage changes in an issue before implementing them.
3. Reproduce the behavior with a small synthetic example. Make one focused change and run the relevant checks below.
4. Push to your fork and open a pull request against `WorkChoir/workchoir` on `main`. Share the outcome and test evidence. A maintainer may ask for a smaller example or a revision.

By contributing, you agree to provide your contribution under the [Apache License 2.0](LICENSE). Identify any third-party material and include the applicable license and notices.

## Check your work

Use a fresh checkout with Git and Node.js 22.13 or newer. Run commands at the repository root.

```sh
npm ci --ignore-scripts
npm run verify
```

A platform change should work without starting a browser. Add a focused test under `test/`. For a UI change, keep the example in `examples/home-lab/` and check its behavior through the local HTTP API.

| Change | Additional checks |
| --- | --- |
| Browser interaction | `npm exec -- playwright install chromium --only-shell`, then `npm run test:browser` |
| Worker or scheduling behavior | `npm run test:durability` with Docker Compose available |
| Static file, fixture, source or documentation | Review the file and update `release-manifest.json`. Run `npm run release:check` |

Install the optional repository hook with `npm run hooks:install`. It checks staged changes against the full working tree. CI also runs verification, browser and recovery tests.

Use synthetic data in tests, screenshots and documentation. Keep operator settings, runtime state and credentials outside the repository. For a proposed change, explain the user-visible outcome, the evidence you checked and any recovery steps. See [review guidance](CODING_STANDARDS.md) and [the source release process](release.md).
