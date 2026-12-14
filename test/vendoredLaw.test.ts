import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

/**
 * TRIPWIRE for the vendored law, because its failure mode is silence.
 *
 * The law in `.github/instructions/` and `.agents/skills/` is a stamped copy of
 * `fuzzifikation/agents` (WP42), and nothing at runtime notices a missing piece: a
 * repo whose `releases.instructions.md` never got committed still builds, still
 * passes every unit test, and quietly loses WP13-WP19 from every session it runs.
 * An absent rule never files a finding, so this test is the finding.
 *
 * It checks four things the loader cannot: the copies exist and are TRACKED (an
 * un-synced new file is invisible law in the next clone), every copy carries its
 * provenance stamp, the always-on set is the set the router claims, and the rule
 * handles WP/TS/TG/SA stay gap-free and duplicate-free across the files that share
 * a numbering space. Renumbering upstream without moving a file trips it; so does
 * adding a law file and forgetting to register it in `bin/sync` or in `AGENTS.md`.
 */
const LAW_DIR = '.github/instructions';
const SKILL_DIR = '.agents/skills';

/** The six files `bin/sync` vendors from upstream `law/`, in vendor order. */
const LAW_FILES = [
  'working-principles',
  'releases',
  'text-style',
  'tooling-gotchas',
  'code-gotchas',
  'subagent-rules',
].map((n) => `${LAW_DIR}/${n}.instructions.md`);

const SKILLS = ['bug-diagnosis', 'prose-style', 'static-review'];

const VENDORED = [...LAW_FILES, ...SKILLS.map((n) => `${SKILL_DIR}/${n}/SKILL.md`)];

/** The law loaded into every session: the floor of a fresh context. */
const ALWAYS_ON = [
  `${LAW_DIR}/working-principles.instructions.md`,
  `${LAW_DIR}/tooling-gotchas.instructions.md`,
  `${LAW_DIR}/subagent-rules.instructions.md`,
];

const lawPath = (name: string) => `${LAW_DIR}/${name}.instructions.md`;
const skillPath = (name: string) => `${SKILL_DIR}/${name}/SKILL.md`;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

/**
 * One number, one rule, wherever it sits: the handles are split across files on
 * purpose (WP13-WP19 and the code half of TG load by glob, WP43-WP46 on demand),
 * and this is the map of who owns what. Upstream `law/AGENTS.shared.md` says the
 * same thing in prose; prose rots, this does not.
 */
const HANDLES: Record<string, { handle: 'WP' | 'TS' | 'TG' | 'SA'; numbers: number[] }> = {
  [lawPath('working-principles')]: { handle: 'WP', numbers: [...range(1, 12), ...range(20, 42), 47, 48] },
  [lawPath('releases')]: { handle: 'WP', numbers: range(13, 19) },
  [skillPath('bug-diagnosis')]: { handle: 'WP', numbers: range(43, 46) },
  [lawPath('tooling-gotchas')]: { handle: 'TG', numbers: range(1, 10) },
  [lawPath('code-gotchas')]: { handle: 'TG', numbers: range(11, 24).filter((n) => n !== 19 && n !== 21) },
  [lawPath('text-style')]: { handle: 'TS', numbers: range(1, 28) },
  [lawPath('subagent-rules')]: { handle: 'SA', numbers: range(1, 9) },
};

/** Definition lines start a line with the handle: `TG14. **Title.**`. */
const definedNumbers = (text: string, handle: string) =>
  [...text.matchAll(new RegExp(`^${handle}(\\d+)\\. `, 'gm'))].map((m) => Number(m[1])).sort((a, b) => a - b);

/** The YAML frontmatter block, or an empty string when there is none. */
const frontmatter = (text: string) => {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  return m ? m[1] : '';
};

const frontmatterField = (text: string, field: string) => {
  const m = new RegExp(`^${field}\\s*:\\s*(.*)$`, 'm').exec(frontmatter(text));
  if (!m) return undefined;
  return m[1].trim().replace(/^["']|["']$/g, '');
};

describe('vendored law from fuzzifikation/agents', () => {
  it('exists, is tracked by git, and carries its provenance stamp', () => {
    for (const rel of VENDORED) {
      expect(existsSync(join(ROOT, rel)), `missing vendored copy: ${rel} (run bin/sync)`).toBe(true);
      expect(read(rel), `unstamped copy, hand-edited or never synced: ${rel}`).toMatch(/agents @ [0-9a-f]{7,}/);
    }
    // Present in the worktree is not the same as shipped: an untracked law file is
    // law that vanishes in the next clone while every test here stays green.
    const probe = spawnSync('git', ['ls-files', '--', ...VENDORED], { cwd: ROOT, encoding: 'utf8' });
    expect(probe.status, probe.stderr).toBe(0);
    const tracked = new Set(probe.stdout.split(/\r?\n/).filter(Boolean));
    expect(VENDORED.filter((rel) => !tracked.has(rel))).toEqual([]);
  });

  it('keeps frontmatter whose name matches its file, and an applyTo the loader can read', () => {
    for (const rel of LAW_FILES) {
      const text = read(rel);
      const name = frontmatterField(text, 'name');
      const stem = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.instructions\.md$/, '');
      expect(name, `${rel}: frontmatter name must equal the file stem`).toBe(stem);
      expect(frontmatterField(text, 'applyTo'), `${rel}: no applyTo, the loader skips the file`).toBeTruthy();
      expect(frontmatterField(text, 'description'), `${rel}: no description`).toBeTruthy();
    }
    for (const rel of SKILLS) {
      const text = read(skillPath(rel));
      expect(frontmatterField(text, 'name'), `${rel}: skill name must equal its folder`).toBe(rel);
      expect(frontmatterField(text, 'description'), `${rel}: a skill description is the only part always loaded`).toBeTruthy();
    }
  });

  it('loads exactly the always-on set the router in AGENTS.md points at', () => {
    const alwaysOn = LAW_FILES.filter((rel) => frontmatterField(read(rel), 'applyTo') === '**').sort();
    expect(alwaysOn).toEqual([...ALWAYS_ON].sort());
    // A new law file or skill with no line in AGENTS.md is law no session is told to read.
    const index = read('AGENTS.md');
    for (const rel of LAW_FILES) {
      expect(index, `AGENTS.md never routes ${rel}`).toContain(rel.slice(rel.lastIndexOf('/') + 1));
    }
    for (const name of SKILLS) {
      expect(index, `AGENTS.md never routes the ${name} skill`).toContain(`\`${name}\``);
    }
  });

  it('holds every rule number its handle owns, once and only once', () => {
    for (const [rel, owner] of Object.entries(HANDLES)) {
      const found = definedNumbers(read(rel), owner.handle);
      expect(found, `${rel}: rules ${owner.handle} changed shape`).toEqual([...owner.numbers].sort((a, b) => a - b));
    }
    // The split files share one numbering space, so the union must be complete:
    // a number that appears in two files, or in none, is a citation that lies.
    for (const [handle, last, retired] of [['WP', 48, []], ['TG', 24, [19, 21]]] as const) {
      const expected = range(1, last).filter((n) => !(retired as readonly number[]).includes(n));
      const all = Object.entries(HANDLES)
        .filter(([, owner]) => owner.handle === handle)
        .flatMap(([rel, owner]) => definedNumbers(read(rel), owner.handle));
      expect(all.length, `${handle} numbers duplicated across files`).toBe(expected.length);
      expect([...all].sort((a, b) => a - b)).toEqual(expected);
    }
  });

  it('keeps the vendored law out of the shipped VSIX', () => {
    // packageStaging.test.ts asserts the payload itself; this is the cheap mirror of
    // the one rule that makes the law safe to vendor into a product repo at all.
    const ignore = read('.vscodeignore');
    for (const folder of ['.github/', '.agents/']) {
      expect(ignore, `${folder} would ship to users`).toMatch(new RegExp(`^\\s*${folder.replace('.', '\\.')}.*$`, 'm'));
    }
  });
});
