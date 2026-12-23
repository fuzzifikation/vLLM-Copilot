import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SOURCE_KIND,
  apply,
  discoverCopilotInstructions,
  findProjectRoot,
  isAlwaysOnApplyTo,
  matchesApplyTo,
  parseInstructionFrontmatter,
  renderInstructionsBlock,
} from '../../dsh/plugin/copilot-instructions.js'
import {
  COPILOT_INSTRUCTIONS_CHILD_ID,
  DEFAULT_MODEL_ROW,
  buildOverlay,
} from '../../dsh/shared/overlay.mjs'

let root = ''
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

function makeRepo() {
  root = mkdtempSync(path.join(tmpdir(), 'vllmc-copilot-instr-'))
  mkdirSync(path.join(root, '.git'), { recursive: true })
  return root
}

/** A stand-in for the user's home, so a real `~/.copilot` never enters a test. */
function makeHome() {
  const home = path.join(root, 'fake-home')
  mkdirSync(home, { recursive: true })
  return home
}

describe('parseInstructionFrontmatter', () => {
  it('parses comma-separated quoted applyTo strings and strips frontmatter', () => {
    const raw = '---\nname: Style\napplyTo: "**/*.md, **/*.txt"\n---\n\n# Rule 1\nBe concise.'
    const parsed = parseInstructionFrontmatter(raw)
    expect(parsed.applyTo).toEqual(['**/*.md', '**/*.txt'])
    expect(parsed.body.trim()).toBe('# Rule 1\nBe concise.')
  })

  it('parses YAML list and inline array applyTo values', () => {
    const block = '---\napplyTo:\n  - "src/**/*.ts"\n  - test/**/*.js\n---\nBody'
    expect(parseInstructionFrontmatter(block).applyTo).toEqual(['src/**/*.ts', 'test/**/*.js'])

    const flow = '---\napplyTo: ["**/*.py", "**/*.pyi"]\n---\nBody'
    expect(parseInstructionFrontmatter(flow).applyTo).toEqual(['**/*.py', '**/*.pyi'])
  })

  it('returns empty applyTo when frontmatter or applyTo is absent', () => {
    expect(parseInstructionFrontmatter('# Plain markdown')).toEqual({ applyTo: [], body: '# Plain markdown' })
    expect(parseInstructionFrontmatter('---\nname: Manual\n---\nOnly manual')).toEqual({
      applyTo: [],
      body: 'Only manual',
    })
  })
})

describe('applyTo matching', () => {
  it('recognizes exactly the three always-on patterns Copilot recognizes', () => {
    expect(isAlwaysOnApplyTo(['**'])).toBe(true)
    expect(isAlwaysOnApplyTo(['**/*'])).toBe(true)
    expect(isAlwaysOnApplyTo(['*'])).toBe(true)
    expect(isAlwaysOnApplyTo(['**/*.ts'])).toBe(false)
    // Copilot prefixes this with `**/` instead of treating it as all-files.
    expect(isAlwaysOnApplyTo(['./**'])).toBe(false)
  })

  it('matches root and nested paths with POSIX and Windows separators', () => {
    expect(matchesApplyTo('README.md', ['**/*.md'])).toBe(true)
    expect(matchesApplyTo('docs/guide/intro.md', ['**/*.md'])).toBe(true)
    expect(matchesApplyTo('src\\app\\index.ts', ['src/**/*.ts'])).toBe(true)
    expect(matchesApplyTo('src/app/index.ts', ['**/*.md', '**/*.txt'])).toBe(false)
  })

  it('anchors no pattern, so a directory name matches at any depth', () => {
    // Copilot prefixes `**/` unless the pattern already starts with `/` or `**/`.
    expect(matchesApplyTo('packages/app/src/button.ts', ['src/**/*.ts'])).toBe(true)
    expect(matchesApplyTo('docs/notes.md', ['src/**/*.ts'])).toBe(false)
  })

  it('anchors a leading slash at the repository root instead of matching nothing', () => {
    // The target is already root-relative, so the anchor has to drop. With the
    // slash kept, `path.posix` compared `/src/**` against `src/a.ts` and the file
    // never activated (measured 2026-12-17).
    expect(matchesApplyTo('src/a.ts', ['/src/**'])).toBe(true)
    expect(matchesApplyTo('src/deep/nested/a.ts', ['/src/**'])).toBe(true)
    expect(matchesApplyTo('packages/app/src/a.ts', ['/src/**'])).toBe(false)
    expect(matchesApplyTo('README.md', ['/*.md'])).toBe(true)
    expect(matchesApplyTo('docs/guide.md', ['/*.md'])).toBe(false)
  })

  it('matches case-insensitively, the way core ignores path case', () => {
    expect(matchesApplyTo('SRC/App/Index.TS', ['src/**/*.ts'])).toBe(true)
    expect(matchesApplyTo('src/app/index.ts', ['SRC/**/*.ts'])).toBe(true)
  })

  it('keeps brace alternatives intact when splitting on commas', () => {
    const parsed = parseInstructionFrontmatter('---\napplyTo: "{src,test}/**/*.ts, docs/**/*.md"\n---\nBody')
    expect(parsed.applyTo).toEqual(['{src,test}/**/*.ts', 'docs/**/*.md'])
    expect(matchesApplyTo('src/a.ts', parsed.applyTo)).toBe(true)
    expect(matchesApplyTo('test/a.ts', parsed.applyTo)).toBe(true)
    expect(matchesApplyTo('lib/a.ts', parsed.applyTo)).toBe(false)
  })

  it('keeps a bracket class intact, because upstream splitGlobAware does', () => {
    // Upstream tracks `{}` and `[]` and no quotes: a "smarter" splitter that
    // tracks quotes instead would split here where Copilot does not.
    const parsed = parseInstructionFrontmatter('---\napplyTo: "**/[a,b]*.ts"\n---\nBody')
    expect(parsed.applyTo).toEqual(['**/[a,b]*.ts'])
  })
})

describe('discoverCopilotInstructions', () => {
  it('loads .github/copilot-instructions.md and partitions .github/instructions/*.instructions.md', () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, '.github', 'instructions', 'nested'), { recursive: true })
    writeFileSync(path.join(repo, '.github', 'copilot-instructions.md'), 'Repo-wide rule')
    writeFileSync(
      path.join(repo, '.github', 'instructions', 'always.instructions.md'),
      '---\napplyTo: "**"\n---\nAlways-on rule',
    )
    writeFileSync(
      path.join(repo, '.github', 'instructions', 'nested', 'docs.instructions.md'),
      '---\napplyTo: "**/*.md"\n---\nDocs rule',
    )
    writeFileSync(
      path.join(repo, '.github', 'instructions', 'manual.instructions.md'),
      '---\nname: Manual\n---\nShould not auto-load',
    )

    const { alwaysOn, scoped } = discoverCopilotInstructions(repo, { homeDir: makeHome() })
    expect(alwaysOn.map((e) => e.displayPath)).toEqual([
      '.github/copilot-instructions.md',
      '.github/instructions/always.instructions.md',
    ])
    expect(scoped.map((e) => e.displayPath)).toEqual(['.github/instructions/nested/docs.instructions.md'])
  })

  it('deduplicates .github/copilot-instructions.md when byte-identical to root AGENTS.md or CLAUDE.md', () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, '.github'), { recursive: true })
    writeFileSync(path.join(repo, 'AGENTS.md'), '  Same instructions  \n')
    writeFileSync(path.join(repo, '.github', 'copilot-instructions.md'), 'Same instructions')

    expect(discoverCopilotInstructions(repo, { homeDir: makeHome() }).alwaysOn).toEqual([])

    writeFileSync(path.join(repo, '.github', 'copilot-instructions.md'), 'Different instructions')
    expect(discoverCopilotInstructions(repo, { homeDir: makeHome() }).alwaysOn.map((e) => e.displayPath)).toEqual([
      '.github/copilot-instructions.md',
    ])
  })

  it('loads ~/.copilot/copilot-instructions.md and ~/.copilot/instructions/** without leaking the home path', () => {
    const repo = makeRepo()
    const home = makeHome()
    mkdirSync(path.join(home, '.copilot', 'instructions', 'deep'), { recursive: true })
    writeFileSync(path.join(home, '.copilot', 'copilot-instructions.md'), 'Personal rule')
    writeFileSync(
      path.join(home, '.copilot', 'instructions', 'deep', 'ts.instructions.md'),
      '---\napplyTo: "**/*.ts"\n---\nPersonal TS rule',
    )

    const { alwaysOn, scoped } = discoverCopilotInstructions(repo, { homeDir: home })
    expect(alwaysOn.map((e) => e.displayPath)).toEqual(['~/.copilot/copilot-instructions.md'])
    expect(alwaysOn[0].content).toBe('Personal rule')
    expect(scoped.map((e) => e.displayPath)).toEqual(['~/.copilot/instructions/deep/ts.instructions.md'])
    // Harness law: no private paths in anything the model or a log can see.
    expect(JSON.stringify({ alwaysOn, scoped })).not.toContain(home)
  })

  it('orders workspace instructions before personal ones, whatever the locale', () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, '.github', 'instructions'), { recursive: true })
    writeFileSync(path.join(repo, '.github', 'copilot-instructions.md'), 'Repo rule')
    writeFileSync(
      path.join(repo, '.github', 'instructions', 'z-repo.instructions.md'),
      '---\napplyTo: "**/*.md"\n---\nRepo docs rule',
    )
    const home = makeHome()
    mkdirSync(path.join(home, '.copilot', 'instructions'), { recursive: true })
    writeFileSync(path.join(home, '.copilot', 'copilot-instructions.md'), 'Personal rule')
    writeFileSync(
      path.join(home, '.copilot', 'instructions', 'a-personal.instructions.md'),
      '---\napplyTo: "**/*.md"\n---\nPersonal docs rule',
    )
    writeFileSync(
      path.join(home, '.copilot', 'instructions', 'm-always.instructions.md'),
      '---\napplyTo: "**"\n---\nPersonal always rule',
    )

    const { alwaysOn, scoped } = discoverCopilotInstructions(repo, { homeDir: home })
    // `~` against `.` is locale-sensitive, so the order is pinned by codepoint,
    // and the personal single file sits last so it cannot crowd repository law
    // out of the baseline byte budget.
    expect(alwaysOn.map((e) => e.displayPath)).toEqual([
      '.github/copilot-instructions.md',
      '~/.copilot/instructions/m-always.instructions.md',
      '~/.copilot/copilot-instructions.md',
    ])
    expect(scoped.map((e) => e.displayPath)).toEqual([
      '.github/instructions/z-repo.instructions.md',
      '~/.copilot/instructions/a-personal.instructions.md',
    ])
  })

  it('walks instruction subfolders only as deep as Copilot does', () => {
    const repo = makeRepo()
    const five = path.join(repo, '.github', 'instructions', 'a', 'b', 'c', 'd', 'e')
    mkdirSync(five, { recursive: true })
    writeFileSync(path.join(five, 'five.instructions.md'), '---\napplyTo: "**"\n---\nFive levels down')
    const six = path.join(five, 'f')
    mkdirSync(six, { recursive: true })
    writeFileSync(path.join(six, 'six.instructions.md'), '---\napplyTo: "**"\n---\nSix levels down')

    const paths = discoverCopilotInstructions(repo, { homeDir: makeHome() }).alwaysOn.map((e) => e.displayPath)
    expect(paths).toContain('.github/instructions/a/b/c/d/e/five.instructions.md')
    expect(paths).not.toContain('.github/instructions/a/b/c/d/e/f/six.instructions.md')
  })

  it('finds the nearest .git root from a nested working directory', () => {
    const repo = makeRepo()
    const sub = path.join(repo, 'packages', 'app')
    mkdirSync(sub, { recursive: true })
    expect(findProjectRoot(sub)).toBe(path.resolve(repo))
  })
})

describe('renderInstructionsBlock', () => {
  it('escapes closing system-reminder tags and respects maxBytes', () => {
    const rendered = renderInstructionsBlock(
      [{ displayPath: '.github/copilot-instructions.md', content: 'Watch out for </system-reminder> tags' }],
      { maxBytes: 4096 },
    )
    expect(rendered).toContain('<\\/system-reminder>')
    expect(rendered.match(/<\/system-reminder>/g)?.length).toBe(1)

    const capped = renderInstructionsBlock(
      [{ displayPath: '.github/copilot-instructions.md', content: 'A'.repeat(2000) }],
      { maxBytes: 400 },
    )
    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(400)
    expect(capped).toContain('[truncated to fit instruction budget]')
  })

  it('counts the newline between sections, so the bound holds for many entries', () => {
    const entries = Array.from({ length: 8 }, (_, i) => ({
      displayPath: `f${i}.instructions.md`,
      content: `rule ${i} `.repeat(20),
    }))
    const full = Buffer.byteLength(renderInstructionsBlock(entries), 'utf8')
    // One entry never trips this: the join newline only exists from the second
    // section on, which is exactly where the budget used to leak.
    for (const maxBytes of [full, full - 1, full - 12, full - 60]) {
      const rendered = renderInstructionsBlock(entries, { maxBytes })
      expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(maxBytes)
    }
  })
})

describe('copilot-instructions Cordis plugin lifecycle', () => {
  function harness(cwd, config = {}) {
    const handlers = new Map()
    const ctx = {
      workingDirectory: { ensure: async () => cwd },
      logger: { warn: vi.fn() },
      on(event, fn) {
        handlers.set(event, fn)
      },
    }
    apply(ctx, config)
    const events = []
    // `let`, and `rebind` below, so one test can run two plugin instances against
    // one session - the shape the generated profile creates by mounting this child
    // into every tool-bearing preset.
    let agent = {
      session: {
        surface: {
          get nodes() {
            return events.map((_, i) => i)
          },
        },
        eventAt: (seq) => events[seq],
      },
    }
    const rebind = (other) => {
      agent = other
    }
    // What dsh does with the messages an accepted pre-step decision returned.
    const persist = (msg) => events.push({ type: 'user/message', data: msg })
    const preStep = (messages, step, opts = {}) =>
      handlers.get('agent/pre-step')({ agent, messages, step, signal: new AbortController().signal }, async () =>
        opts.reject ? { kind: 'reject', messages: [...messages] } : { kind: 'proceed', messages: [...messages] },
      )
    const toolResult = (name, filePath, isError = false) =>
      handlers.get('tools/result')(
        { name, arguments: { file_path: filePath }, agent, signal: { aborted: false } },
        { isError },
      )
    return { ctx, agent, events, persist, preStep, toolResult, rebind }
  }

  function writeRepoRules(repo, home) {
    mkdirSync(path.join(repo, '.github', 'instructions'), { recursive: true })
    mkdirSync(path.join(home, '.copilot'), { recursive: true })
    writeFileSync(path.join(home, '.copilot', 'copilot-instructions.md'), 'Personal rule')
    writeFileSync(path.join(repo, '.github', 'copilot-instructions.md'), 'Always-on repo rule')
    writeFileSync(
      path.join(repo, '.github', 'instructions', 'md.instructions.md'),
      '---\napplyTo: "**/*.md"\n---\nMarkdown rule',
    )
    writeFileSync(
      path.join(repo, '.github', 'instructions', 'json.instructions.md'),
      '---\napplyTo: "**/*.json"\n---\nJSON rule',
    )
  }

  const userMsg = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }

  it('loads the always-on baseline once on pre-step with structured source disclosure', async () => {
    const repo = makeRepo()
    const home = makeHome()
    writeRepoRules(repo, home)
    const { persist, preStep } = harness(repo, { homeDir: home })

    const first = await preStep([userMsg], 1)
    expect(first.messages).toHaveLength(2)
    const baseline = first.messages[1]
    expect(baseline.source.kind).toBe(SOURCE_KIND)
    expect(baseline.source.form).toBe('instructions')
    expect(baseline.source.baseline).toBe(true)
    // The Web GUI renders `changes` as the disclosure list, so every injected
    // file has to appear there as a set entry.
    expect(baseline.source.changes).toEqual([
      { action: 'set', path: '.github/copilot-instructions.md' },
      { action: 'set', path: '~/.copilot/copilot-instructions.md' },
    ])
    expect(baseline.content[0].text).toContain('Always-on repo rule')
    expect(baseline.content[0].text).toContain('Instructions from: ~/.copilot/copilot-instructions.md')
    expect(baseline.content[0].text).toContain('Personal rule')
    expect(baseline.content[0].text).not.toContain('Markdown rule')
    persist(baseline)

    // A later step with nothing to say returns the decision untouched.
    const second = await preStep([], 2)
    expect(second.messages).toHaveLength(0)
  })

  it('coalesces scoped touches of one step into a single message on the next pre-step', async () => {
    const repo = makeRepo()
    const home = makeHome()
    writeRepoRules(repo, home)
    const { events, persist, preStep, toolResult } = harness(repo, { homeDir: home })

    const first = await preStep([userMsg], 1)
    persist(first.messages[1])

    // A touch that matches no scoped rule queues nothing.
    toolResult('read', 'tools/index.py')
    expect((await preStep([], 2)).messages).toHaveLength(0)

    // Three matching touches inside one step: one block per distinct rule, and
    // the second `.md` read must not duplicate the first.
    toolResult('read', 'docs/README.md')
    toolResult('read', 'docs/NOTES.md')
    toolResult('write', 'package.json')
    // Nothing arrived outside a pre-step: the tool-result callback only queues.
    expect(events).toHaveLength(1)
    const step = { id: 's1', role: 'user', content: [{ type: 'text', text: 'tool round' }], source: { kind: 'user' } }
    const third = await preStep([step], 3)
    const scoped = third.messages.filter((m) => m.source?.kind === SOURCE_KIND)
    expect(scoped).toHaveLength(1)
    // Spliced in right after the messages this step claimed, not appended after them.
    expect(third.messages[0]).toBe(step)
    expect(third.messages[1]).toBe(scoped[0])
    expect(third.messages[1].content[0].text).toContain('Markdown rule')
    expect(third.messages[1].content[0].text).toContain('JSON rule')
    expect(third.messages[1].content[0].text).toContain(
      'Additional repository Copilot instructions apply to the file you just accessed.',
    )
    expect(scoped[0].source.form).toBe('instructions')
    expect(scoped[0].source.baseline).toBe(false)
    expect(scoped[0].source.changes).toEqual([
      { action: 'set', path: '.github/instructions/md.instructions.md' },
      { action: 'set', path: '.github/instructions/json.instructions.md' },
    ])
    persist(scoped[0])

    // Once delivered, further matching touches stay quiet: emitted means injected.
    toolResult('edit', 'CHANGELOG.md')
    expect((await preStep([], 4)).messages).toHaveLength(0)
  })

  it('injects a touched rule once when two instances both see the tool result', async () => {
    // One touched file, seen by every mounted copy: one block. Two patch rows naming
    // this module import it twice and each registers its own `tools/result` listener
    // (measured on 0.3.0-rc.4), so the queue of rules waiting for a step is
    // per-session state and belongs at module scope. Stated honestly: this case is
    // also caught by reading the transcript when a copy first builds its state, and
    // the copy that runs second in the same step is caught by dsh threading the
    // decision into it; the shared queue is what makes the answer independent of the
    // order the copies happen to run in, instead of a happy accident of vendor
    // chaining and persistence timing.
    const repo = makeRepo()
    const home = makeHome()
    writeRepoRules(repo, home)
    const first = harness(repo, { homeDir: home })
    const second = harness(repo, { homeDir: home })
    second.rebind(first.agent)
    const ours = (m) => m.source?.kind === SOURCE_KIND

    const a = await first.preStep([userMsg], 1)
    first.persist(a.messages[1])

    // One touched file, reported to both copies: one block.
    first.toolResult('read', path.join(repo, 'notes.md'))
    second.toolResult('read', path.join(repo, 'notes.md'))
    const drained = await first.preStep([], 2)
    const scoped = drained.messages.filter(ours)
    expect(scoped).toHaveLength(1)
    expect(scoped[0].content[0].text).toContain('Markdown rule')
    expect(scoped[0].source.paths).toEqual(['.github/instructions/md.instructions.md'])
    first.persist(scoped[0])
    // The second copy has nothing left to say: the file is in the session now, and
    // it learns that from the shared answer, not from its own history.
    expect((await second.preStep([], 2)).messages).toHaveLength(0)
  })

  it('keeps one baseline when a second copy runs the same step without seeing the first', async () => {
    // Defensive, and named as such: today dsh threads an accepted pre-step decision
    // into the next listener, so a second copy sees the first one's block and stays
    // quiet (measured - a two-row boot ships one baseline). The guarantee should not
    // rest on a vendor's hook-chaining order, so the shared per-session answer holds
    // it even when the two copies are handed the same step independently.
    const repo = makeRepo()
    const home = makeHome()
    writeRepoRules(repo, home)
    const first = harness(repo, { homeDir: home })
    const second = harness(repo, { homeDir: home })
    second.rebind(first.agent)
    const ours = (m) => m.source?.kind === SOURCE_KIND

    const a = await first.preStep([userMsg], 1)
    expect(a.messages.filter(ours)).toHaveLength(1)
    const b = await second.preStep([userMsg], 1)
    expect(b.messages.filter(ours)).toHaveLength(0)
  })

  it('keeps queued scoped files pending across a rejected pre-step and delivers them when accepted', async () => {
    const repo = makeRepo()
    const home = makeHome()
    writeRepoRules(repo, home)
    const { persist, preStep, toolResult } = harness(repo, { homeDir: home })

    const first = await preStep([userMsg], 1)
    persist(first.messages[1])

    toolResult('read', 'docs/README.md')
    const rejected = await preStep([userMsg], 2, { reject: true })
    expect(rejected.kind).toBe('reject')
    expect(rejected.messages).toHaveLength(1)

    const accepted = await preStep([userMsg], 3)
    expect(accepted.messages).toHaveLength(2)
    const scoped = accepted.messages[1]
    expect(scoped.content[0].text).toContain('Markdown rule')
    expect(scoped.source.changes).toEqual([{ action: 'set', path: '.github/instructions/md.instructions.md' }])
  })
})

describe('overlay mounting of copilot-instructions', () => {
  it('mounts vllmc-copilot-instructions into tool presets and deduplicates on regeneration', () => {
    const dump = [
      '- id: deepseek-account',
      '  config: {}',
      `- id: ${DEFAULT_MODEL_ROW}`,
      '  config:',
      '    provider: deepseek',
      '    model: deepseek-chat',
      '- id: preset-standard',
      '  config:',
      '    id: standard',
      '    plugins:',
      '      - id: agent-instructions',
      "        name: '@deepseek-ai/dsh-agent-instructions'",
      '- id: preset-ptc',
      '  config:',
      '    id: ptc',
      '    plugins:',
      '      - id: agent-instructions',
      "        name: '@deepseek-ai/dsh-agent-instructions'",
    ].join('\n')

    const first = buildOverlay(dump, { model: 'qwen3' })
    expect(first.yml).toContain(`- id: ${COPILOT_INSTRUCTIONS_CHILD_ID}`)
    expect(first.yml).toContain("name: 'dsh-adapter-vllmc/copilot-instructions'")
    expect(first.yml.match(new RegExp(`- id: ${COPILOT_INSTRUCTIONS_CHILD_ID}`, 'g'))?.length).toBe(2)

    // Re-running buildOverlay against output containing the previous mount
    // strips and restates cleanly (never duplicates).
    const second = buildOverlay(first.yml, { model: 'qwen3' })
    expect(second.yml.match(new RegExp(`- id: ${COPILOT_INSTRUCTIONS_CHILD_ID}`, 'g'))?.length).toBe(2)
  })
})
