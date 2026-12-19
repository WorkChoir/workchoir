# Prepare a public source artifact

WorkChoir's working source may sit inside a workspace containing private research, bindings and runtime records. The release tool copies only the files named in `release-manifest.json` into a **fresh directory**. It does not publish, initialize Git, commit, or select a license.

Run the following commands at the WorkChoir repository root.

```sh
npm run verify
npm run release:export -- /absolute/path/to/fresh-workchoir
npm run release:check -- /absolute/path/to/fresh-workchoir
```

The destination's parent must already exist. The destination itself must not exist and must be outside the source directory. The exported repository contains both the platform and the Home Lab example. Run commands at its root. Install development dependencies in the exported directory, then run `npm run verify` before establishing a clean repository. Review the [Apache-2.0 license](LICENSE), [notices](NOTICE) and [maintainer checklist](MAINTAINING.md) before distribution.

`npm run release:check` without an argument checks the working source. Both this check and `release:export` fail with `unclassified-source-file` when a file is missing from the allowlist and has no intentional exclusion. No files are added automatically. The check walks the application directory, including untracked files, without relying on Git or following symlinks.

With a directory argument, `release:check` checks **every file in the release artifact**, rejects unexpected or missing files, and verifies the SHA-256 hashes, lengths and executable flags in `.release-integrity.json`. Run strict artifact checks before installing dependencies or initializing Git. Those operations add files outside the artifact inventory. The inventory detects accidental modification. It does not authenticate the author.

Checks reject symlinks, non-text inputs, traversal paths, runtime/credential files, personal home-directory paths, non-generic example project bindings and several recognizable secret formats. Failure messages identify the rule without echoing matched values or filesystem paths. These deterministic checks do not prove that arbitrary prose is public or detect every possible secret; review additions to the allowlist and the exported content. Never add private bindings, internal research or supplied source documents to the manifest.

## Resolve an unclassified file

Compare recently added files, including untracked files, to `release-manifest.json` locally. CI output omits filenames and contents. For a public addition, review the file and add its exact relative path to `files`. CI and local hooks are also listed so the exported repository retains its checks. For private material, use a private directory outside the application.

If a development file must remain in the source tree only, create `release-exclusions.json` at the application root with an array of entries like this one.

```json
[
  { "path": "tools/local-preview.mjs", "reason": "Maintainer preview utility for the parent workspace" }
]
```

Each entry must identify a single existing file with a nonempty reason. Duplicates, directory rules, globs, traversal paths, stale entries and overlaps with `files` fail validation. Keep the entries suitable for review in the source repository. The exporter forbids the exclusions file in the public artifact. Rerun `npm run verify` after classifying the file.

The following paths already have fixed exclusions. The source walk skips their contents and the manifest cannot authorize them.

- Git and dependencies use `.git` and `node_modules`. Generated output uses root `dist` and `coverage`, `.DS_Store` and the exporter's root `.release-integrity.json`.
- Local records and credentials use `.home-lab`, `.workchoir`, `private`, `.aws`, `.codex`, `.agents`, `.ssh`, `.env`, `.env.*`, `credentials`, `auth.json`, `id_rsa` and `id_ed25519`.
- Local bindings, databases, logs, keys and supplied documents have reserved suffixes `.local.json`, `.sqlite`, `.sqlite-shm`, `.sqlite-wal`, `.db`, `.log`, `.pem`, `.key`, `.pdf`, `.docx` and `.pptx`.
