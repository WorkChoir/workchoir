# Reopen or upgrade an existing Home Lab

Use this when an installation already has work you want to keep. For a first
visit use the [examples](../examples/README.md).

## My Domains are missing

**Pause before adding a Domain or restoring a backup.** A new checkout can
open its own demonstration data. Find the launcher that previously showed
your work. Check which process is serving the browser’s address and compare
its settings with the launcher.

| Entry point | Default port | Default state relative to the checkout |
| --- | --- | --- |
| Home Lab, `npm start` | 4318 | `.home-lab/` |
| Library tutorial, `npm run tutorial` | 4320 | `.workchoir/tutorial/` |
| API only, `npm run start:api` | 4319 | `.workchoir/` |

For Home Lab, identify these **independently**.

- **Source** — the release directory and version the launcher runs. A development branch can contain unrelated edits.
- **Configuration** — `HOMELAB_CONFIG` selects the private Domain and repository bindings. Reuse the original IDs.
- **History** — `HOMELAB_DATA_DIR` holds the journals, artifacts and retained work. An intact configuration alone cannot reconstruct the history.
- **Services** — preserve the port, optional host connections, runtime tools, Temporal address and namespace. One running installation should own the namespace.

If the terminal cannot list the launcher directory, check the account and
the application’s access to that folder first. Running a script through
`sh` still requires read access. Avoid broad permission changes or copying
credentials into a different directory.

### Check the journal before starting

Run from the WorkChoir source root in a shell with the **original launcher’s**
settings. For a private installation with an external configuration file,
the following read-only check rejects missing paths and empty journals.
Use the configuration and state paths you found. Do not guess new ones.

```sh
(
  set -eu
  case ${HOMELAB_DATA_DIR:-} in /*) ;; *) echo "Set an absolute HOMELAB_DATA_DIR" >&2; exit 1 ;; esac
  case ${HOMELAB_CONFIG:-} in /*) ;; *) echo "Set an absolute HOMELAB_CONFIG" >&2; exit 1 ;; esac
  for file in "$HOMELAB_CONFIG" "$HOMELAB_DATA_DIR/homelab.sqlite" "$HOMELAB_DATA_DIR/platform.sqlite"
  do
    if [ ! -f "$file" ] || [ ! -s "$file" ] || [ ! -r "$file" ]; then
      printf 'Missing, empty or unreadable file: %s\n' "$file" >&2
      exit 1
    fi
  done
  export HOMELAB_DATA_DIR HOMELAB_CONFIG
  npm run status -- --json
  npm run status -- --releases
  npm run status -- --publications
)
```

Compare the totals, pending commands and a known Case with earlier records.
Use `npm run diagnose -- --case "$CASE_ID"` with the same exported settings
and a real ID. These commands read the journals even with the server down.
Keep the results private. If they describe a different workspace, find the
original paths before starting anything.

## Upgrade without losing the trail

1. **Record the baseline.** Save the release revision, launcher settings,
   Domain names, Case and Run counts, one linked work thread and any existing
   blockers. Check **Workers**, unsent questions, pending releases and
   schedules. Let active operations settle. Pausing model starts leaves
   previously authorized external actions independent.
2. **Prepare the new release separately.** Read the
   [upgrade notes](../CHANGELOG.md). In a clean checkout of the intended
   tag run `npm ci --ignore-scripts`, `npm run release:check` and
   `npm run check`. Preserve the previous source, lockfile, dependencies
   and local edits. Leave the new host stopped.
3. **Stop the identified server gracefully.** Use Ctrl+C in its terminal
   or its normal service manager. Confirm the port is free and the original
   process has exited. Inspect any remaining lock or reservation. A timeout
   gives no proof that a worker stopped.
4. **Take a private snapshot.** Copy the entire stopped data directory
   together with its configuration, launcher and required private settings.
   Include associated SQLite files, artifacts and retained checkouts.
   Keep the backup outside source control. The [Temporal deployment](../deployment/README.md)
   has separate persistent storage. Preserve that storage and its connection
   settings. Never run a test copy against the live namespace.
5. **Verify the backup before switching.** Compare both copied databases
   with the stopped originals. Run SQLite `PRAGMA integrity_check` on each
   backup database and expect `ok`. Check artifact counts and sample file
   hashes. If anything differs, keep the old installation intact and investigate.
6. **Change only the source path in the launcher.** Use absolute paths for
   state and configuration. Repeat the journal check from the new root.
   Start the host once through the launcher. A restart can resume previously
   approved work, including unsent questions. Use a fresh browser session.

## Prove the upgrade worked

- Confirm the serving process runs the intended release and opens the original
  data directory. A page at the expected port proves only that a server answered.
- Open **Portfolio** and the saved thread. Compare Domains, history, review
  decisions and an attachment against the baseline. Investigate unexpected
  differences, including missing records behind unchanged totals.
- Open **Workers** and compare reservations. Use **Check worker** when
  offered. Keep an uncertain attempt on hold. A question that may have
  reached a model needs an explicit retry. Leave existing blocked work for
  its owner.
- With the same settings, run `npm run doctor -- --all` and inspect the
  results for configured services. This checks prerequisites. It does not
  run a model task, open a PR or prove publishing works.

**If you need to roll back**, first stop the new host and preserve its
current state separately. Compare any new work, remote PRs, deployments
and coordinator activity with the snapshot. Resolve differences with the
owner before restoring the matching prior source, dependencies,
configuration and state. Recheck the journal and reopen one host. Never
replay an uncertain external action just because the older journal lacks
its receipt.
