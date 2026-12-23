import { describe, it, expect } from 'vitest'
import { formatClientLogReport, redactClientText } from '../../src/vscode/harness/client-log.js'

describe('browser client log redaction', () => {
  it('keeps useful DSH module diagnostics while removing URLs and credentials', () => {
    const line = formatClientLogReport({
      kind: 'client-sync',
      message: 'Some plugins could not sync. @deepseek-ai/dsh-client-ui-account-notifications client-modules: waiting for activation',
      stack: 'Error at http://127.0.0.1:59580/assets/index.js?token=abc:1:2\nBearer abc.def.ghi',
    })
    expect(line).toContain('@deepseek-ai/dsh-client-ui-account-notifications')
    expect(line).toContain('waiting for activation')
    expect(line).not.toContain('127.0.0.1')
    expect(line).not.toContain('abc.def.ghi')
    expect(line).not.toContain('\n')
    expect(line).toContain('[url]:1:2')
  })

  it('redacts a quoted value cut at the truncation boundary without leaking its tail', () => {
    const out = formatClientLogReport({ kind: 'error', name: 'Error', message: `password="two word secret ${'x'.repeat(900)}` })
    expect(out).toBeDefined()
    expect(out).not.toContain('two word')
    expect(out).not.toContain('secret')
    expect(out).toContain('[redacted]')
  })

  it('never retains a bare endpoint port as if it were source coordinates', () => {
    const out = redactClientText('route http://127.0.0.1:59580. gateway https://gw.internal:8443')
    expect(out).not.toContain('59580')
    expect(out).not.toContain('8443')
    expect(out).not.toContain('127.0.0.1')
    expect(out).toBe('route [url]. gateway [url]')
  })

  it('redacts common tokens, URL credentials, query secrets, e-mail addresses and filesystem paths', () => {
    const input = [
      'Authorization: Bearer supersecretvalue',
      'api_key=abc1234567890',
      'sk-1234567890abcdefghijklmnop', // leak-scan:allow fake key, input to a redaction assertion
      'tvly-1234567890abcdefghijkl',
      'https://user:password@example.test/private?x=1',
      'Person@example.test',
      'C:\\Users\\alice\\private\\project\\file.ts:10:2',
      'at /home/alice/private/file.js:2:3',
    ].join(' ')
    const out = redactClientText(input)
    for (const secret of ['supersecretvalue', 'abc1234567890', 'sk-1234567890', 'tvly-1234567890', 'user:password', '/private?x=1', 'Person@example.test', 'alice']) {
      expect(out).not.toContain(secret)
    }
    expect(out).toContain('Authorization: [redacted]')
    expect(out).toContain('[url]')
    expect(out).toContain('[email]')
    expect(out).toContain('[path]')
  })

  it('redacts a long key by what sits inside it, not by a digit that happens to follow', () => {
    const key = `${'k'.repeat(31)}1`
    const out = redactClientText(`retry exhausted on ${key} and nothing else`)
    expect(out).toContain('[redacted]')
    expect(out).not.toContain(key)
    // A long run with no digit stays: the catch-all is deliberately conservative,
    // and the named shapes above are what catch a key that looks like a word.
    expect(redactClientText('notadigitanywhereinthislongtokenvalue')).toContain('notadigitanywhereinthislongtokenvalue')
  })

  it('removes a scheme-less address and the session behind it', () => {
    const out = redactClientText('socket closed at ws (127.0.0.1:59580/sessions/sess_9f2c4a1b)')
    expect(out).toContain('[address]')
    expect(out).not.toContain('127.0.0.1')
    expect(out).not.toContain('59580')
    expect(out).not.toContain('sess_9f2c4a1b')
    expect(redactClientText('open localhost:9999/sessions/sess_7')).toContain('[address]')
  })

  it('rejects unknown kinds, non-objects, and empty reports', () => {
    expect(formatClientLogReport(null)).toBeUndefined()
    expect(formatClientLogReport(['x'])).toBeUndefined()
    expect(formatClientLogReport({ kind: 'prompt', message: 'secret' })).toBeUndefined()
    expect(formatClientLogReport({ kind: 'error' })).toBeUndefined()
  })

  it('bounds each field and the whole log line', () => {
    const line = formatClientLogReport({ kind: 'error', name: 'E'.repeat(500), message: 'm'.repeat(5000), stack: 's'.repeat(8000) })
    expect(line).toBeDefined()
    expect(line!.length).toBeLessThanOrEqual(2800)
    expect(line!.startsWith('harness client error: ')).toBe(true)
  })
})
