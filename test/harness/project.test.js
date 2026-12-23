/**
 * The wire projection (`dsh/plugin/project.js`) sends exactly ONE system
 * message, ahead of the conversation. Two real breakages shaped it:
 *
 * 2026-12-20 (unreleased 1.40.10): after a personality change, dsh re-rendered
 * its system prompt mid-session and kept the refreshed `system` message inside
 * retained history behind the assistant turn. The projection preserved that
 * position, the core's system-first validation rejected the envelope, and the
 * session died with `Message ordering violation` on every turn.
 *
 * 2026-12-23 (1.40.12): the hoist that fixed the first bug emitted the refreshed
 * prompt as a SECOND leading `system` entry. DeepSeek accepts that; Qwen does
 * not. Its chat template on vLLM answers HTTP 400 `System message must be at
 * the beginning.` whenever a system message is not the one leading entry, which
 * is exactly what a settings toggle produces by re-rendering the prompt. Both
 * findings reproduce live against Qwen3.8-Flash-Next-FP8 on the owner's server.
 * Upstream's own `dsh-llm-pi-ai` joins its system texts with a blank line into
 * one prompt for the same reason, and Copilot's messageConverter does too.
 */
import { describe, expect, it } from 'vitest'
import { toWireMessages } from '../../dsh/plugin/project.js'

describe('dsh/plugin/project.js toWireMessages', () => {
  it('folds the request prompt and a refreshed in-history render into ONE leading system message', () => {
    // The shape a DSH settings toggle produces: prompt up front, the user turns,
    // an assistant answer, and the refreshed prompt arriving as a trailing
    // system message. One system entry, or Qwen's template refuses the turn.
    const { messages } = toWireMessages({
      system: 'the new voice prompt',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'user', content: 'and again' },
        { role: 'assistant', content: [{ type: 'text', text: 'answered' }] },
        { role: 'system', content: [{ type: 'text', text: 'the re-rendered prompt' }] },
      ],
    })
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'user', 'assistant'])
    expect(messages[0].content).toBe('the new voice prompt\n\nthe re-rendered prompt')
    expect(messages[1].content).toBe('hi')
    expect(messages[3].content).toBe('answered')
  })

  it('keeps transcript order inside the single prompt, and leads with it without options.system', () => {
    const { messages } = toWireMessages({
      messages: [
        { role: 'user', content: 'first' },
        { role: 'system', content: 'earlier refresh' },
        { role: 'assistant', content: 'ok' },
        { role: 'system', content: 'later refresh' },
      ],
    })
    expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant'])
    expect(messages[0].content).toBe('earlier refresh\n\nlater refresh')
    expect(messages[1].content).toBe('first')
    expect(messages[2].content).toBe('ok')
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
