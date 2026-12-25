# Contributing to WorkChoir

Your first contribution can be a confusing instruction, a screen-reader report or a new example of how your team finishes work. Try the [tutorial](https://workchoir.github.io/workchoir/), then [open a report](https://github.com/WorkChoir/workchoir/issues/new/choose). We welcome first-time contributors.

## Propose a change

1. Read the [code of conduct](CODE_OF_CONDUCT.md) and [decision process](GOVERNANCE.md). Use the [private reporting path](SECURITY.md) for security issues.
2. Fork the repository, clone your fork and create a topic branch. Discuss new permissions, integrations or storage changes in an issue before implementing them.
3. Reproduce the behavior with a small synthetic example. Make one focused change and run the relevant checks below.
4. Push to your fork and open a pull request against `WorkChoir/workchoir` on `main`. Share the outcome and test evidence. A maintainer may ask for a smaller example or a revision.

By contributing, you agree to provide your contribution under the [Apache License 2.0](LICENSE). Identify any third-party material and include the applicable license and notices.

## Turn a field report into a regression test

Start with the owner's question. “Why is the next change waiting?” is easier to reproduce with two synthetic changes than a copy of a real journal. Give the first PR a reported merge, remove the matching approval, then open the second change. The first PR should stay visible. The next worker should wait and the owner should see the missing evidence.

For a change to a [shared decision](docs/platform.md#how-home-lab-and-embedded-clients-agree-on-work), use the same saved records in the platform read, Home Lab view and command that advances the work. Test what happens when another tab acts between the read and the command. Keep the decision in WorkChoir and render the reason and permitted next actions in the UI.

| Report | Second case to try |
| --- | --- |
| The merge counted too early | Restore the approval and verified merge but leave local checkout sync pending. Check progress and the separate sync warning. |
| A question ran twice | Restart before dispatch, then after a possible dispatch. Only the proven unsent question may resume automatically. |
| Archive disappeared | Compare a confirmed stop before push with an uncertain push. Filing the safe revision must leave its Decision undecided. |
| A retry hid my plan | Compare a foreign Domain link with two competing local retries. Reverse the input order and check that stop controls remain available. |
| The board changed when I refreshed | Reverse two conflicting Project observations. Add a linked Case, then make one source stale. Check the column, reason and evidence. |

If two agents share the work, have the test author supply the reproduction, expected observation and failing command. The implementer returns the change and any remaining gap. The test author reruns the original scenario through the public entry point and reports what the owner would now see.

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
