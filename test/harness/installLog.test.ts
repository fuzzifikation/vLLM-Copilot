import { describe, expect, it, vi } from 'vitest'
import { installerLines } from '../../src/vscode/harness/install-log.js'

/**
 * The installer log is the progress indicator now, so the splitter is the thing
 * that decides whether the user reads sentences or half a word. Both line
 * endings matter: npm repaints one line with `\r` when it thinks a terminal is
 * listening and prints `\n` lines otherwise, and a pipe cuts a chunk wherever it
 * likes, never where a sentence does.
 */
describe('installerLines', () => {
  it('emits newline-separated lines', () => {
    const lines: string[] = []
    const sink = installerLines((l) => lines.push(l))
    sink.push('npm http fetch GET 200 https://registry.npmjs.org/a\nnpm http fetch GET 200 https://registry.npmjs.org/b\n')
    expect(lines).toEqual([
      'npm http fetch GET 200 https://registry.npmjs.org/a',
      'npm http fetch GET 200 https://registry.npmjs.org/b',
    ])
  })

  it('treats a carriage return as the end of a line, so a repaint shows as frames', () => {
    const lines: string[] = []
    const sink = installerLines((l) => lines.push(l))
    sink.push('reify:0%\rreify:40%\rreify:100%\n')
    expect(lines).toEqual(['reify:0%', 'reify:40%', 'reify:100%'])
  })

  it('holds a partial line until the rest of it arrives', () => {
    const lines: string[] = []
    const sink = installerLines((l) => lines.push(l))
    sink.push('added 312 pack')
    expect(lines).toEqual([])
    sink.push('ages in 41s\n')
    expect(lines).toEqual(['added 312 packages in 41s'])
  })

  it('emits the last line on flush even with no newline to end it', () => {
    const lines: string[] = []
    const sink = installerLines((l) => lines.push(l))
    sink.push('npm warn deprecated foo@1.0.0')
    sink.flush()
    expect(lines).toEqual(['npm warn deprecated foo@1.0.0'])
  })

  it('drops blank and whitespace-only lines', () => {
    const onLine = vi.fn()
    const sink = installerLines(onLine)
    sink.push('\n\n   \r\n\r')
    sink.flush()
    expect(onLine).not.toHaveBeenCalled()
  })

  it('redacts credentials embedded in a registry URL before anyone sees the line', () => {
    const lines: string[] = []
    const sink = installerLines((l) => lines.push(l))
    sink.push('npm http fetch GET 200 https://diete:s3cr3t@npm.internal.corp/@deepseek-ai%2fdsh 512ms\n')
    expect(lines).toEqual(['npm http fetch GET 200 https://***@npm.internal.corp/@deepseek-ai%2fdsh 512ms'])
  })

  it('leaves an ordinary registry URL alone', () => {
    const lines: string[] = []
    const sink = installerLines((l) => lines.push(l))
    sink.push('npm http fetch GET 200 https://registry.npmjs.org/typescript 12ms\n')
    expect(lines).toEqual(['npm http fetch GET 200 https://registry.npmjs.org/typescript 12ms'])
  })
})
