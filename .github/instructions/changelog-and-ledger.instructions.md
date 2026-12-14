---
name: changelog-and-ledger
description: "Repo-specific changelog facts (manifest blob URL, intent-paragraph shape, rc-is-not-shipped) and the code-review ledger rule. The general epistemology is WP15-WP21 and WP20-WP21 upstream."
applyTo: "CHANGELOG.md,docs/code-review.md,package.json"
---

# Changelog and ledger rules for this repo

Upstream owns the epistemology; only what is specific to this extension is stated here.

- Repo-specific, verified: **the `package.json` `changelog` field points at the CHANGELOG.md blob URL, never at a GitHub release.** Marketplace versions and git releases are deliberately different things, and not every version gets a git release. A VSIX-installed extension shows the packaged `CHANGELOG.md` snapshot in its extension page and ignores the manifest field; the field only feeds Marketplace installs.
- Shape on top of WP18: the intent paragraph sits directly under the version heading, before `### Added`; each major structural entry states its goal first, then the change as its consequence.
- WP15, sharpened for this repo: the owner's own rc and VSIX testing is not a shipped version, so an rc-only bug never earns a `Fixed` entry.

- `docs/code-review.md` is the ledger. WP20 and WP21 apply verbatim: live findings only, the entry dies in the fixing commit, standing rulings and rejection lists stay. No local restatement needed.
