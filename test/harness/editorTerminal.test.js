/**
 * Lifecycle tripwires for mcp__vllmc_editor__run_terminal. The VS Code API is
 * replaced with a small terminal double so closing a shell, losing its end
 * event, emitting control sequences and producing huge output are deterministic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const vscode = vi.hoisted(() => {
  const listeners = new Map()
  const listen = (name) => (fn) => {
    const list = listeners.get(name) ?? []
    list.push(fn)
    listeners.set(name, list)
    return {
      dispose: () => {
        const current = listeners.get(name) ?? []
        listeners.set(name, current.filter((candidate) => candidate !== fn))
      },
    }
  }
  const api = {
    listeners,
    window: {
      terminals: [],
      onDidCloseTerminal: listen('close'),
      onDidChangeTerminalShellIntegration: listen('integration'),
      onDidEndTerminalShellExecution: listen('end'),
      createTerminal: (options) => api.create(options),
    },
    create: () => {
      throw new Error('no fake terminal installed')
    },
    fire(name, event) {
      for (const fn of [...(listeners.get(name) ?? [])]) fn(event)
    },
    close(terminal) {
      const index = api.window.terminals.indexOf(terminal)
      if (index >= 0) api.window.terminals.splice(index, 1)
      api.fire('close', terminal)
    },
  }
  return api
})

vi.mock('vscode', () => vscode)

const { createEditorTools } = await import('../../src/vscode/harness/editor-tools.ts')

/**
 * Install the next terminal createTerminal() returns. Execution events match
 * VS Code's ordering: read() finishes first, then the end event arrives on a
 * microtask with the exit code. `never` leaves the next read pending forever.
 */
function installTerminal({ chunks = ['ok\n'], exitCode = 0, emitEnd = true, never = false, attach = 'ready', attachDelay = 0 } = {}) {
  let terminal
  let shell
  const commands = []
  terminal = { name: '', shellIntegration: undefined, show() {}, dispose() {} }
  shell = {
    executeCommand(command) {
      commands.push(command)
      let index = 0
      let completed = false
      const execution = {
        commandLine: { value: command, confidence: 3, isTrusted: true },
        read() {
          return {
            [Symbol.asyncIterator]() {
              return this
            },
            next() {
              if (index < chunks.length) return Promise.resolve({ value: chunks[index++], done: false })
              if (never) return new Promise(() => {})
              if (!completed) {
                completed = true
                if (emitEnd) queueMicrotask(() => vscode.fire('end', { terminal, execution, exitCode }))
              }
              return Promise.resolve({ value: undefined, done: true })
            },
            return() {
              return Promise.resolve({ value: undefined, done: true })
            },
          }
        },
      }
      return execution
    },
  }
  vscode.create = (options) => {
    terminal.name = options.name
    vscode.window.terminals.push(terminal)
    if (attach === 'ready') terminal.shellIntegration = shell
    if (attach === 'delayed') {
      setTimeout(() => {
        terminal.shellIntegration = shell
        vscode.fire('integration', { terminal, shellIntegration: shell })
      }, attachDelay)
    }
    return terminal
  }
  return { terminal, shell, commands }
}

function terminalTool() {
  return createEditorTools({ disposables: [] }).tools().find((tool) => tool.name === 'run_terminal')
}

beforeEach(() => {
  vscode.listeners.clear()
  vscode.window.terminals.length = 0
  vscode.create = () => {
    throw new Error('no fake terminal installed')
  }
})

afterEach(() => {
  vi.useRealTimers()
})

describe('run_terminal lifecycle', () => {
  it('strips terminal control sequences even when a chunk boundary splits one', async () => {
    installTerminal({
      chunks: ['\x1b', ']633;C', '\x07\x1b[32mHEAD\x1b[0m\r\nafter\n\x1b]0;window title\x07'],
      exitCode: 0,
    })

    const outcome = await terminalTool().run({ command: 'colored' }, new AbortController().signal)

    expect(outcome).toEqual({
      text: '```console\nHEAD\nafter\n```\n[exit code: 0]',
    })
    expect(outcome.text).not.toMatch(/[\x1b\x07]|633;|\[32m|window title/)
  })

  it('bounds huge output in memory and keeps both the opening head and the failure tail', async () => {
    installTerminal({
      chunks: ['\x1b]633;C\x07HEAD-MARK\n', 'noise-'.repeat(120_000), '\nTAIL-FAILURE-CODE-17\n'],
      exitCode: 1,
    })

    const outcome = await terminalTool().run({ command: 'noisy' }, new AbortController().signal)

    expect(outcome.text).toContain('HEAD-MARK')
    expect(outcome.text).toContain('TAIL-FAILURE-CODE-17')
    expect(outcome.text).toMatch(/\[\.\.\. \d+ characters omitted \.\.\.\]/)
    expect(outcome.text).not.toContain('\x1b')
    expect(outcome.text.length).toBeLessThan(60_120)
    expect(outcome.text).toContain('[exit code: 1]')
  })

  it('returns immediately when the terminal closes mid-command, preserving partial output', async () => {
    const fake = installTerminal({ chunks: ['before close\n'], never: true })
    const pending = terminalTool().run({ command: 'long-running', timeoutMs: 120_000 }, new AbortController().signal)
    await vi.waitFor(() => expect(fake.commands).toEqual(['long-running']))

    vscode.close(fake.terminal)

    let guard
    const outcome = await Promise.race([
      pending,
      new Promise((_, reject) => {
        guard = setTimeout(() => reject(new Error('terminal close did not settle the tool')), 750)
      }),
    ]).finally(() => clearTimeout(guard))
    expect(outcome.isError).toBe(true)
    expect(outcome.text).toContain('before close')
    expect(outcome.text).toContain('[exit code: unknown]')
    expect(outcome.text).toContain('[terminal closed before the command reported completion')
    expect(outcome.text).not.toContain('timed out')
  })

  it('returns partial output on an ordinary timeout', async () => {
    installTerminal({ chunks: ['partial output\n'], never: true })

    const outcome = await terminalTool().run({ command: 'still-running', timeoutMs: 30 }, new AbortController().signal)

    expect(outcome.text).toContain('partial output')
    expect(outcome.text).toContain('[exit code: unknown]')
    expect(outcome.text).toContain('[timed out; the command may still be running in the editor terminal]')
    expect(outcome.isError).toBeUndefined()
  })

  it('returns the output with an unknown exit code after the five-second grace, without leaving its timer behind', async () => {
    vi.useFakeTimers()
    installTerminal({ chunks: ['finished output\n'], emitEnd: false })

    const pending = terminalTool().run({ command: 'ended-without-event' }, new AbortController().signal)
    await vi.advanceTimersByTimeAsync(5_000)

    expect(await pending).toEqual({
      text: '```console\nfinished output\n```\n[exit code: unknown]',
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('charges the shell-integration timeout once, fails fast on the same terminal, and recovers if it attaches later', async () => {
    vi.useFakeTimers()
    const fake = installTerminal({ attach: 'never' })
    const tool = terminalTool()

    const first = tool.run({ command: 'first' }, new AbortController().signal)
    const firstRejected = expect(first).rejects.toThrow(/did not attach shell integration within 10 s/)
    await vi.advanceTimersByTimeAsync(10_000)
    await firstRejected
    expect(fake.commands).toEqual([])

    // The same terminal is still open. Do not spend another ten seconds on it.
    const second = tool.run({ command: 'second' }, new AbortController().signal)
    const secondRejected = expect(second).rejects.toThrow(/close the "DSH Harness" terminal/)
    await secondRejected
    expect(fake.commands).toEqual([])

    // A late attachment is usable immediately; the failed diagnosis is not sticky.
    fake.terminal.shellIntegration = fake.shell
    expect(await tool.run({ command: 'third' }, new AbortController().signal)).toEqual({
      text: '```console\nok\n```\n[exit code: 0]',
    })
    expect(fake.commands).toEqual(['third'])
  })

  it('waits for a delayed shell integration on a fresh terminal', async () => {
    installTerminal({ attach: 'delayed', attachDelay: 20 })

    const outcome = await terminalTool().run({ command: 'after-attach' }, new AbortController().signal)

    expect(outcome.text).toContain('[exit code: 0]')
    expect(outcome.text).toContain('ok')
  })
})
