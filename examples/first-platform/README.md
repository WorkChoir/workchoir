# Community library

The door sign says the library closes at 2 pm. The newsletter says 4 pm. Give the owner enough evidence to resolve the conflict.

From the repository root with Git and Node.js 22.13 or later, run

```sh
npm ci --ignore-scripts
npm run tutorial
```

Open the printed Domain link. Under **Backlog**, look for **Check Saturday opening hours before the next newsletter**. Under **Squads and Agents**, inspect the draft **Hours researcher**. The first five steps of the [illustrated tutorial](https://workchoir.github.io/workchoir/) need no provider or Docker.

Stop with Ctrl+C and run the same command again. The same Idea should appear once. State lives in `.workchoir/tutorial` by default. Change the port with `WORKCHOIR_TUTORIAL_PORT=4322 npm run tutorial`. Do not start two hosts on the same state directory.

## Adapt the client

In [start.mjs](start.mjs), `tutorial()` launches [Home Lab](../home-lab/README.md) with the [starter catalogue](domains.json). The `provision()` function uses the [same API](../../docs/platform.md) as a custom interface.

1. Request an in-memory session token from the local host.
2. Create the Domain, then use its ID to create a Squad.
3. Create a draft Researcher with permission requests for reading context and writing a research note.
4. Add an Idea with the two pieces of evidence. The owner chooses when to start a Case.

Each creation uses a stable idempotency key. To try a different fictional example, change the `lesson` values **and** use a fresh `key`. Update the description and evidence in `provision()` to match. Reusing an old key with changed inputs is a conflict. The optional live tutorial requires the [coordinator](../../deployment/README.md) and a [supported runtime](../../agent-runtime.md).
