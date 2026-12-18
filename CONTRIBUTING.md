# Contributing to WorkChoir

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
