# Maintainer checklist

Use this list when preparing a public change or release. The service is experimental. A passing test run covers the paths it exercises.

## Before publishing

- Check rights to new code, logos, fixtures and documentation. Verify Apache-2.0 in LICENSE and package metadata, update NOTICE when needed, and retain third-party attribution. The conduct policy carries its own attribution.
- Inspect the entire publication history for private material, including old commits, tags, issues, build logs and artifacts. Run `gitleaks git . --redact --log-opts=--all` and review every new source path. Keep operator data and product identifiers outside examples.
- Check dependency licenses and run `npm audit`. Review install scripts, new Actions and permission changes. Keep workflow dependencies pinned. The source distribution excludes installed dependencies, toolchains and model credentials.
- Start from a clean checkout. Use the commands in [CONTRIBUTING](CONTRIBUTING.md). Run the tutorial twice and check that one Idea remains. Verify the [source export](release.md) in a fresh directory. Include migration and rollback notes in the changelog.
- Require successful verification on the supported Node matrix, the browser suite and the recovery suite. Use a pull request with review for sensitive changes. Never approve a release based only on an agent summary.

## Repository settings and community

- Keep the issue forms, pull request template, support channel, governance, attribution and private security reporting path working. Verify the security form before directing reporters to it. Keep Actions permissions minimal and inspect dependency update proposals before merging.
- Protect the main branch against force pushes and deletion. Check the effective rules after changing visibility. Keep an account recovery plan outside the repository.
- Review new reports for sensitive data. Welcome first contributions, give a small reproduction, specify acceptance criteria and credit the people who help. Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in discussions and reviews.
- Pages is built from `main` and `/docs`. Check the live page, relative assets, copy controls and phone layout. Verify that links point to the intended revision. For broken documentation, revert the change through a reviewed commit and recheck the deployed site.
- For a versioned release, record the exact revision and checks, inspect the package contents with `npm pack --dry-run`, and tag only the tested revision. Publishing source, publishing an npm package and deploying an installation are separate decisions. The npm publish guard stays enabled.
