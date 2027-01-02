# Start with a question

Open **Guided setup** in Home Lab or visit `#setup`. The workspace strip shows the data directory name, Domain count, mode and latest recorded activity. If the count is surprising, use **Reconnect existing workspace** before adding anything. A launcher may select a different [configuration and journal](home-lab-upgrades.md).

## First session

1. Choose **Try a sample**. The approved homepage says *Field notes* and production says *Archives*. Compare the mismatch, a match, a missing deployment record and a denied action. The fixture uses the same content and revision decision as the web check. It never contacts a provider.
2. Choose **Use my project**. Enter a question and a Domain name. A repository is optional. For an existing Domain select **Add a specialist** or open `#setup/<domain-id>`.
3. Expand **Sources and project details**. Select existing resource labels or add source notes. Your browser can infer a name, build checks, targets and ownership from selected package manifests, CI YAML, catalog metadata, Markdown and text. It extracts a few recognized labels without interpreting YAML. Review or delete the suggestions. It reads up to ten files of 64 KB each and sends only the edited labels to the local host.
4. **Save for later** keeps the question and labels in the local journal. **Resume setup** reopens the same draft after restart. **Preview setup** suggests a work type and role from a few keywords. Change either and update the preview. The review shows the proposed mission, possible outputs, missing access, runtime and capacity. The coordinator is needed for workflows only.
5. Choose an existing specialist, a reusable persona or a new specialist. Matching Agents stay in their Domain and keep existing settings. Multiple matches require a choice. Assigning a persona creates a fresh draft from its shared mission and role. A new specialist starts with context and artifact capabilities. A separate checkbox proposes research access on eligible new drafts. Every actual tool still needs an individual grant. See [Team and tools](team-tools.md).
6. Confirm the preview. New assignments are drafts. Use **Open Ask** to review your question in an offline worksheet or send it to an active specialist. Labels enter the message only when selected. The question stays out of the address bar. You can also preview a full Software or Editorial team. Use **Inspect plan** to check login and runtime readiness before activating a specific Agent. **Suspend** revokes active authority.
7. Review the answer. Save a reusable method only if useful. Activation, recurring schedules and publication have separate decisions.

A browser cannot register host paths. Connecting a repository requires a trusted configuration entry with the Domain ID. See [Home Lab bindings](../examples/home-lab/README.md). Local setup notes can mention multiple projects and services without granting access to them. Never put credentials or sensitive records into a setup field. Completed setup records remain in the journal. **Recently set up** shows the last five completed setups.

## Share a job starter

Under **Job starters**, select a built-in example and **Export JSON**. The download contains the template alone. To adapt it, change the text in the editor or load the edited file, choose **Preview import**, inspect the differences and confirm **Install template**. **Use starter** fills an editable form for a new Domain. The owner chooses whether to include the suggested criteria when composing the first question.

The format is `workchoir.job/v1`. Its complete fields are defined by [the parser](../lib/setup-jobs.mjs).

- Use a lowercase ID starting with a letter, a positive integer version, a supported work type and a built-in role. Include a short name, example question, objective, one to six stage criteria, expected observation and migration note. Text fields are single-line.
- Capabilities must be `["context.read","artifact.write"]`. Templates cannot carry runtime settings, schedules, grants, scripts or approvals. Review all free text for sensitive content or unsafe instructions. Use invented examples.
- Include three synthetic observations. Exactly matching text earns `match`, different text earns `mismatch` and a null observation earns `unknown`. Preview recomputes all three. These examples test the fixture contract. They cannot certify actual work.
- Increase the version to update a local template. A workspace supports 50 local IDs. **Preview rollback** and **Confirm rollback** restore the previous local version or deactivate the first. Existing assignments, edited drafts and work history stay untouched. An ID’s next version must exceed the highest ever installed, including rolled-back versions.

Skills remain separate. Imported Markdown is reviewed as text. Recognized references to scripts, shell snippets or executable requirements receive an advisory flag. No scripts or linked files are loaded or executed by import.

## Optional Claude Code specialist

The default provider is Codex. The Guide still requires its dedicated Codex Agent. For a direct specialist question the embedding host can explicitly configure `runtimeConfig.templates.claude` and `runtimeConfig.kits.claude` with reviewed OCI digests, and `runtimeConfig.claudeAskBudgetUsd` with a positive number. Review the [sandbox requirements](../agent-runtime.md) and enroll an Anthropic API key through the host's supported Docker mechanism. Existing approval of a different runtime configuration does not carry over. There is no automatic billing fallback.

Choose **Claude Code** on a new specialist draft and update the preview. The provisioned local microVM must expose only the selected provider. Direct questions pass through the same capacity and shutdown checks as Codex. The CLI runs in bare print mode with an empty tool list, an empty MCP configuration and a client-side spending limit. The limit is an estimate and charges can exceed it. See [Claude Code CLI flags](https://code.claude.com/docs/en/cli-reference). WorkChoir accepts only a successful [structured output](https://code.claude.com/docs/en/headless) matching the Ask schema after confirmed shutdown. Uncertain stops hold capacity for reconciliation. The tests simulate Docker and the CLI. This distribution includes no preverified Claude image or live provider claim.

## Embed and verify

- `GET /api/setup` returns the workspace summary, choices, saved drafts, recent setups, templates and practice results. `POST /api/setup/preview` accepts a question and either a new name or a Domain ID. Preview responses carry a digest for `POST /api/setup/install`. Save an incomplete draft with `POST /api/setup/save`. Updates require the returned draft ID and revision as `draftId` and `expectedRevision`.
- `POST /api/setup/review-job` accepts `{action:"import", template}` or `{action:"rollback", id, revision}`. Send that input plus the preview digest to `POST /api/setup/install-job`. Use a stable `Idempotency-Key` for retries of each mutation.
- Hosts can provide `reconnectWorkspaces: [{ id, name, dataDir }]` to the server factory. `POST /api/setup/reconnect` accepts a registered ID and checks for readable Case and platform tables with SQLite in read-only mode. It returns counts, never paths, record contents or credentials. This cannot verify configuration or perform a migration. Switching installations stays with the original launcher.
- Run `node --import ./test/fixtures/isolate.mjs --test test/setup*.test.mjs` for the offline contracts and `npm run test:browser` for the end-to-end exercises. Use isolated synthetic data for deployment credentials, provider identity and restart tests.
