import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stageForVsce } from '../scripts/package-vsix.mjs';

const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/**
 * TRIPWIRE for the dual-license split, because the failure mode is a COMMIT.
 *
 * Packaging used to overwrite the tracked root LICENSE with the MIT text and
 * restore it afterwards. A hard kill cannot restore it, and the self-heal on the
 * next packaging run does not help a commit made in between: the wrong license
 * lands in permanent history. The wrapper now packages from a staged copy, so
 * the root file is never written, and this test fails if anyone reintroduces a
 * direct edit of it.
 */
describe('dual-license invariants', () => {
  // VSCE cannot be told what to skip: it globs the ENTIRE cwd (the glob only
  // excludes node_modules) and applies `.vscodeignore` afterwards, recompiling
  // every pattern from scratch for every path it walked. At the repository root
  // that is O(scratch files x ignore rules): 66-75 s measured here, with 145k
  // gitignored files under ./temp alone feeding 51 patterns (a CPU profile of
  // the run is all minimatch parsing) — the "4.6-4.7 s on an idle machine" this
  // comment once claimed was only ever true of an unusually clean tree, and the
  // 30 s budget below is a speed limit on local clutter, not on the assertion.
  // So the tripwire asks VSCE about the SAME staged copy the packager hands it
  // (`stageForVsce` is the packager's own staging step, imported, not
  // duplicated): the exact payload that ships, in well under a second, on any
  // machine. Everything the packager must hand to the runtime is asserted in
  // THIS one run, because a second `vsce ls` would double the cost for no new
  // signal.
  it('includes the runtime update page and the harness payload in the actual VSCE payload list', { timeout: 120_000 }, () => {
    const stage = mkdtempSync(join(tmpdir(), 'vllm-copilot-payloadcheck-'));
    let result;
    try {
      stageForVsce(ROOT, stage);
      // No --no-dependencies here: the payload's node_modules entries are part of
      // what this checks, and a rule that drops one is invisible to the rest.
      result = spawnSync(process.execPath, [
        join(ROOT, 'node_modules', '@vscode', 'vsce', 'vsce'), 'ls',
      ], { cwd: stage, encoding: 'utf8' });
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
    expect(result.status, result.stderr).toBe(0);
    const lines = result.stdout.split(/\r?\n/);
    expect(lines).toContain('resources/update.md');
    // Both shipped Markdown pages. The onboarding page is the one the harness's
    // web_search answer routes a user to, so a `.vscodeignore` edit that drops it
    // leaves instructions pointing at a file that is not in the product.
    expect(lines).toContain('resources/first-steps.md');
    // A BSD-2-Clause dependency ships compiled code, and the clause requires its
    // license text to travel with it. `.vscodeignore` re-includes that package file
    // by file, so an edit to that list can drop the LICENSE and every other gate
    // stays green: license:check reads manifests, and license:notices:check compares
    // THIRD-PARTY-NOTICES.txt to the dependency list, never the payload to the rules.
    expect(lines).toContain('node_modules/best-effort-json-parser/LICENSE');
    // The harness is a feature of this extension now, and it runs from files
    // outside out/: the plugin dsh loads, the shared helpers the extension
    // imports at runtime, the certified version pin and the status-bar font.
    // A `.vscodeignore` edit that drops one ships a harness that cannot start,
    // with every unit test still green.
    for (const required of [
      'dsh/dsh.json',
      'dsh/plugin/index.js',
      'dsh/plugin/adapter.js',
      'dsh/plugin/capture.js',
      'dsh/plugin/copilot-instructions.js',
      'dsh/plugin/editor-open.js',
      // The editor phonebook and its two consumers: one dsh serves every VS
      // Code window, so the registry reader, the tool child and the workspace
      // handoff all have to be next to the adapter when dsh loads the profile.
      'dsh/plugin/editor-registry.js',
      'dsh/plugin/editor-tools.js',
      'dsh/plugin/workspace-handoff.js',
      'dsh/plugin/persona.js',
      'dsh/plugin/client.js',
      'out/vscode/harness/promptCommands.js',
      'dsh/plugin/package.json',
      'dsh/plugin/cordis.patch.yml',
      'dsh/shared/overlay.mjs',
      'dsh/shared/core-staging.mjs',
      'harness-personalities/supportive-mentor.json',
      'harness-personalities/critical-senior-dev.json',
      'harness-personalities/sarcastic-robot.json',
      'harness-personalities/spartan.json',
    ]) {
      expect(lines, `${required} missing from the VSIX payload`).toContain(required);
    }
    // Type-only and never loaded: the `**/*.d.mts` rule must keep it out.
    expect(lines).not.toContain('dsh/shared/overlay.d.mts');
    // Scratch directories the staging copy skips. Listed as payload when the
    // question was asked at the repo root — untracked tool files that never
    // ship. In the stage they cannot appear, and this pins that the stage is
    // the tree being asked about.
    expect(lines.some(l => /^(temp|\.tools|\.vscode-test)\//.test(l))).toBe(false);
    // Allowlist of top-level entries: a blacklist alone lets every new dev
    // folder (such as `bench/` or `notes/`) ship silently into the VSIX.
    const allowedTop = new Set([
      'CHANGELOG.md',
      'LICENSE',
      'README.md',
      'THIRD-PARTY-NOTICES.txt',
      'docs',
      'dsh',
      'harness-personalities',
      'model-configs',
      'node_modules',
      'out',
      'package.json',
      'prompt-replacements',
      'resources',
      'schemas',
    ]);
    const unexpectedTop = [...new Set(lines.filter(Boolean).map(l => l.split('/')[0]))].filter(top => !allowedTop.has(top));
    expect(unexpectedTop, 'unexpected top-level entries in VSIX payload — add to .vscodeignore or allowlist').toEqual([]);
    expect(lines).not.toContain('model-configs/README.md');
  });

  it('keeps the root LICENSE byte-identical to the BUSL source of truth', () => {
    // An in-place MIT substitution, however it happened, shows up here as a
    // modification and fails the suite before it can be committed.
    expect(read('LICENSE')).toBe(read(join('licenses', 'LICENSE-BUSL-1.1.txt')));
  });

  it('holds the BUSL source license at the root, never the MIT extension license', () => {
    const root = read('LICENSE');
    expect(root.split(/\r?\n/)[0]).toBe('Business Source License 1.1');
    // Not a substring check: the BUSL grant clause legitimately NAMES the MIT
    // license as a possible Additional Use Grant, so "contains MIT License"
    // proves nothing about which text is installed.
    expect(root).not.toBe(read(join('licenses', 'LICENSE-MIT.txt')));
  });

  it('keeps both canonical license texts in licenses/', () => {
    expect(read(join('licenses', 'LICENSE-BUSL-1.1.txt'))).toContain('Business Source License 1.1');
    expect(read(join('licenses', 'LICENSE-MIT.txt'))).toContain('MIT License');
    expect(read('package.json')).toContain('"license": "MIT"');
  });

  it('keeps the licenses folder out of the shipped extension', () => {
    // Shipping the folder would put the source license inside the VSIX next to
    // a manifest that declares MIT.
    expect(read('.vscodeignore')).toMatch(/^licenses\/$/m);
  });

  it('keeps the extension-host E2E harness out of the shipped extension', () => {
    // Real leak, caught 2026-10-05: the first packaged build after adding
    // test/e2e carried five out-e2e/ files into the VSIX (130 -> 135 entries),
    // and no existing check noticed — the staging test verifies required
    // content, never forbidden content. Harness code, mocha scenarios and a
    // downloaded VS Code must never reach a user's machine.
    const ignore = read('.vscodeignore');
    expect(ignore).toMatch(/^out-e2e\/$/m);
    expect(ignore).toMatch(/^\.vscode-test\/$/m);
    expect(ignore).toMatch(/^\.vscode-test\.mjs$/m);
  });

  it('keeps the core-proof fixtures out of the shipped extension', () => {
    // parity/ is 18.8 KB of scenario and fixture JSON that only scripts/ reads
    // (core-proof, parity-export). Nothing on the runtime path opens it, and the
    // packager copies the whole tree, so a build-time directory ships silently
    // unless a check names it.
    const ignore = read('.vscodeignore');
    expect(ignore).toMatch(/^parity\/$/m);
  });

  it('packages through the staging wrapper from the build', () => {
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts['package:vsix']).toContain('package-vsix.mjs');
    expect(scripts.build).toContain('package:vsix');
  });

  it('ships the core declarations and emits them inside the prepublish path', () => {
    // The staged core's typed surface depends on TWO build facts, and each can
    // die silently: (a) the gitignore-style `*.ts` rule above also matches
    // `.d.ts`, so the negation is the only reason out/core/*.d.ts ships —
    // dropping it un-types the bridge's staged copy with every test still
    // green; (b) `vscode:prepublish` reruns `compile`, whose rmSync wipes
    // out/, so `core:decl` must run INSIDE compile or packaging ships JS with
    // no declarations. Pin both.
    const ignore = read('.vscodeignore');
    expect(ignore).toMatch(/^!out\/core\/\*\*\/\*\.d\.ts$/m);
    const scripts = JSON.parse(read('package.json')).scripts;
    expect(scripts.compile).toContain('core:decl');
  });

  it('refuses to overwrite an edited root license during packaging', () => {
    const root = mkdtempSync(join(tmpdir(), 'vllm-license-draft-'));
    const sourceLicense = 'Business Source License 1.1\n';
    const draft = 'work in progress\n';
    try {
      mkdirSync(join(root, 'scripts'));
      mkdirSync(join(root, 'licenses'));
      copyFileSync(join(ROOT, 'scripts', 'package-vsix.mjs'), join(root, 'scripts', 'package-vsix.mjs'));
      writeFileSync(join(root, 'licenses', 'LICENSE-BUSL-1.1.txt'), sourceLicense);
      writeFileSync(join(root, 'licenses', 'LICENSE-MIT.txt'), 'MIT License\n');
      writeFileSync(join(root, 'LICENSE'), draft);

      const result = spawnSync(process.execPath, [join(root, 'scripts', 'package-vsix.mjs')], { encoding: 'utf8' });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain('root LICENSE does not match');
      expect(readFileSync(join(root, 'LICENSE'), 'utf8')).toBe(draft);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
