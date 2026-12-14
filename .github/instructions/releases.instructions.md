---
name: releases
description: "WP13–WP19: version numbers are the owner's, a version string says nothing about whether anything shipped, changelog epistemology (unreleased work never happened), feature-versus-refactor entries, intent-before-content, terse entries against verbose commits. Loads on manifest and changelog files."
applyTo: "**/package.json,**/CHANGELOG.md,**/pyproject.toml,**/Cargo.toml,**/*.nuspec"
---

<!-- vendored from fuzzifikation/agents @ 08c5c38, synced 2026-12-14. Do not edit here: edit upstream and re-run bin/sync -->

# Versions, Releases and Changelogs

WP13–WP19 of the working principles, filed here so a session editing prose or code without touching a manifest does not carry release law. The WP numbering is shared with `working-principles.instructions.md`: one number, one rule, wherever it sits. A release, a version bump, or a changelog edit needs this file read in full, and WP47 still bans writing the release script without your ask.

## 1 Versions and releases

WP13. **Never change a version number without explicit approval.** The owner dictates versions.

WP14. **A version number says nothing about releases.** `-rcN` means internal work: not shipped, not published, history still editable (untagged = draft, and squashing a draft is hygiene). Never conclude from a version string that something was released, and never propose publishing because one exists.

## 2 Changelogs

WP15. **If no user ever saw it, it never happened.** `Fixed` entries describe issues experienced in a shipped version. A bug introduced and fixed inside one unreleased cycle is work in progress: no entry.

WP16. **Never compare against never-shipped intermediate behavior** ("during this rc, X used to happen"). Same law: it never happened.

WP17. **New features get entries; internal refactors do not.**

WP18. **Intent before content.** One short paragraph under the version heading says why the release exists; the entries follow. State the why once, not per entry.

WP19. Terse changelog for humans; verbose commit message for the next reader.
