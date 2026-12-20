/**
 * The wire projection (`dsh/plugin/project.js`) keeps every system message
 * ahead of the conversation. Named for the real breakage it catches, found
 * while testing the unreleased 1.40.10 harness on 2026-12-20: after a
 * personality change, dsh re-rendered its system prompt mid-session and kept
 * the refreshed `system` message inside retained history behind the assistant
 * turn. The projection preserved that position, the core's system-first
 * validation rejected the envelope, and the running session died with
 * `Message ordering violation` on every turn. New sessions worked; only the
 * one that had lived through the change could not.
 */
import { describe, expect, it } from 'vitest'
import { toWireMessages } from '../../dsh/plugin/project.js'

describe('dsh/plugin/project.js toWireMessages', () => {
  it('hoists a mid-transcript system message above the conversation instead of failing the wire', () => {
    // The failed session's exact shape: prompt up front, the user turns, an
    // assistant answer, and the persona refresh arriving as a trailing
    // system message.
    const { messages } = toWireMessages({
      system: 'the new voice prompt',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'user', content: 'and again' },
        { role: 'assistant', content: [{ type: 'text', text: 'answered' }] },
        { role: 'system', content: [{ type: 'text', text: 'the re-rendered prompt' }] },
      ],
    })
    expect(messages.map((m) => m.role)).toEqual(['system', 'system', 'user', 'user', 'assistant'])
    expect(messages[0].content).toBe('the new voice prompt')
    expect(messages[1].content).toBe('the re-rendered prompt')
    expect(messages[2].content).toBe('hi')
    expect(messages[4].content).toBe('answered')
  })

  it('keeps transcript order among hoisted system messages and leads without options.system', () => {
    const { messages } = toWireMessages({
      messages: [
        { role: 'user', content: 'first' },
        { role: 'system', content: 'earlier refresh' },
        { role: 'assistant', content: 'ok' },
        { role: 'system', content: 'later refresh' },
      ],
    })
    expect(messages.map((m) => m.role)).toEqual(['system', 'system', 'user', 'assistant'])
    expect(messages.map((m) => m.content)).toEqual(['earlier refresh', 'later refresh', 'first', 'ok'])
  })

  it('drops a re-render that repeats an already-leading prompt and an empty one', () => {
    const { messages } = toWireMessages({
      system: 'one prompt',
      messages: [{ role: 'system', content: 'one prompt' }, { role: 'user', content: 'hi' }, { role: 'system', content: [] }],
    })
    expect(messages.map((m) => m.role)).toEqual(['system', 'user'])
    expect(messages.map((m) => m.content)).toEqual(['one prompt', 'hi'])
  })

  it('leaves tool turns, their ids, and failure prefixes where the conversation put them', () => {
    const { messages } = toWireMessages({
      messages: [
        { role: 'system', content: 'voice' },
        { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'read', arguments: '{}' }] },
        { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'data' }], isError: true },
      ],
    })
    expect(messages.map((m) => m.role)).toEqual(['system', 'assistant', 'tool'])
    expect(messages[2].content).toBe('Error: data')
    expect(messages[2].tool_call_id).toBe('c1')
  })
})
