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
- Repo-specific, enforced by a test: **a version bump is a four-file unit.** `package.json`, `package-lock.json` (the version appears twice there), `resources/update.md`, and `CHANGELOG.md`. `test/byok.test.ts` requires the update page to open with `<!-- updatePage: <version> -->` equal to the manifest version AND to name that version inside its notice sentence, so a bump that skips the page goes red at `npm test`, not at release time.
- Consequence of that pin, verified 2026-12-21 while bumping 1.40.12: a shipped page cannot legally keep its old stamp, so every release is by construction a page revision and opens once for every user **while the hook is in** - it has been out since 1.40.12, so the stamp rule currently buys a shipped-but-unread page and keeps the bump unit at four files. The runtime rule "a version bump that leaves the page alone stays silent" is real in `src/vscode/commands/byok.ts` and unreachable through a packaged build; nobody should schedule work on making it reachable without deciding to relax the test first.
- Owner ruling 2026-12-21 on the shape of that page: the lead paragraph under the notice line is **this release's** news and is rewritten on every bump; everything from the `## About the DeepSeek Harness` heading down is **evergreen** and carries no dated lifecycle news ("new to this lifecycle", "the old setting X is gone", a named runtime version in a heading). The page reopens for every user on every bump, so dated text below the lead is re-announced as what's new until it is pruned.

- `docs/code-review.md` is the ledger. WP20 and WP21 apply verbatim: live findings only, the entry dies in the fixing commit, standing rulings and rejection lists stay. No local restatement needed.
