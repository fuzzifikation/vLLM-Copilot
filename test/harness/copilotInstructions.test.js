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
  it('recognizes always-on patterns', () => {
    expect(isAlwaysOnApplyTo(['**'])).toBe(true)
    expect(isAlwaysOnApplyTo(['**/*'])).toBe(true)
    expect(isAlwaysOnApplyTo(['**/*.ts'])).toBe(false)
  })

  it('matches root and nested paths with POSIX and Windows separators', () => {
    expect(matchesApplyTo('README.md', ['**/*.md'])).toBe(true)
    expect(matchesApplyTo('docs/guide/intro.md', ['**/*.md'])).toBe(true)
    expect(matchesApplyTo('src\\app\\index.ts', ['src/**/*.ts'])).toBe(true)
    expect(matchesApplyTo('src/app/index.ts', ['**/*.md', '**/*.txt'])).toBe(false)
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

    const { alwaysOn, scoped } = discoverCopilotInstructions(repo)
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

    expect(discoverCopilotInstructions(repo).alwaysOn).toEqual([])

    writeFileSync(path.join(repo, '.github', 'copilot-instructions.md'), 'Different instructions')
    expect(discoverCopilotInstructions(repo).alwaysOn.map((e) => e.displayPath)).toEqual([
      '.github/copilot-instructions.md',
    ])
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
})

describe('copilot-instructions Cordis plugin lifecycle', () => {
  function harness(cwd) {
    const handlers = new Map()
    const ctx = {
      workingDirectory: { ensure: async () => cwd },
      logger: { warn: vi.fn() },
      on(event, fn) {
        handlers.set(event, fn)
      },
    }
    apply(ctx)
    const injected = []
    const events = []
    const agent = {
      session: {
        surface: {
          get nodes() {
            return events.map((_, i) => i)
          },
        },
        eventAt: (seq) => events[seq],
      },
      inject(msg) {
        injected.push(msg)
        events.push({ type: 'user/message', data: msg })
      },
    }
    return { handlers, agent, injected, events }
  }

  it('injects always-on baseline once on pre-step and scoped files once on matching tool touch', async () => {
    const repo = makeRepo()
    mkdirSync(path.join(repo, '.github', 'instructions'), { recursive: true })
    writeFileSync(path.join(repo, '.github', 'copilot-instructions.md'), 'Always-on repo rule')
    writeFileSync(
      path.join(repo, '.github', 'instructions', 'md.instructions.md'),
      '---\napplyTo: "**/*.md"\n---\nMarkdown rule',
    )

    const { handlers, agent, injected, events } = harness(repo)
    const preStep = handlers.get('agent/pre-step')
    const toolResult = handlers.get('tools/result')
    const userMsg = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } }

    const first = await preStep(
      { agent, messages: [userMsg], step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'proceed', messages: [userMsg] }),
    )
    expect(first.messages).toHaveLength(2)
    expect(first.messages[1].source.kind).toBe(SOURCE_KIND)
    expect(first.messages[1].source.baseline).toBe(true)
    expect(first.messages[1].content[0].text).toContain('Always-on repo rule')
    expect(first.messages[1].content[0].text).not.toContain('Markdown rule')
    events.push({ type: 'user/message', data: first.messages[1] })

    // Second step does not duplicate the baseline.
    const second = await preStep(
      { agent, messages: [], step: 2, signal: new AbortController().signal },
      async () => ({ kind: 'proceed', messages: [] }),
    )
    expect(second.messages).toHaveLength(0)

    // Non-matching file touch injects nothing.
    toolResult({ name: 'read', arguments: { file_path: 'src/index.ts' }, agent, signal: { aborted: false } }, { isError: false })
    expect(injected).toHaveLength(0)

    // Matching markdown touch injects md.instructions.md once.
    toolResult({ name: 'read', arguments: { file_path: 'docs/README.md' }, agent, signal: { aborted: false } }, { isError: false })
    expect(injected).toHaveLength(1)
    expect(injected[0].content[0].text).toContain('Markdown rule')

    // Second matching touch does not re-inject.
    toolResult({ name: 'edit', arguments: { file_path: 'CHANGELOG.md' }, agent, signal: { aborted: false } }, { isError: false })
    expect(injected).toHaveLength(1)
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
