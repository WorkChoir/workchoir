# Security policy

We review reports against the current default branch. This early project has no supported older release lines.

## Report privately

[Open a private advisory](https://github.com/WorkChoir/workchoir/security/advisories/new). If that form is unavailable, use the public contact address on [the maintainer’s profile](https://github.com/dolfolife). Request a private channel first. Keep sensitive details out of issues, discussions and pull requests.

Describe the affected revision, expected boundary, observed effect and a minimal reproduction with synthetic data. Omit tokens, personal information, private repository links and raw agent transcripts. A maintainer will coordinate investigation, a fix and disclosure with you. If you disclosed a credential, revoke it with its provider.

## Trust boundaries

- The HTTP session represents one local owner. Any trusted script served on the same origin can act as that owner. Keep loopback services private and serve only reviewed assets.
- Treat repository files, uploaded text, URLs, tool output and generated suggestions as untrusted. Independently review changes and external effects. A citation proves which source was referenced, not that a statement is accurate.
- Keep provider login, configuration, journals and backups outside version control. The local store retains history after a source is removed. See [how to erase it](docs/data-and-privacy.md#erase-everything). Use synthetic data for demonstrations.
- Review [worker isolation](agent-runtime.md) before enabling real agents and [coordinator deployment](deployment/README.md) before scheduling work. Report unexpected access to another Domain or actions outside a reviewed plan privately.
