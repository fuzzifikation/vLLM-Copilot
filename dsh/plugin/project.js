/**
 * Projection from the harness message vocabulary (dsh RequestMessage[]) into the
 * core's OpenAI wire vocabulary. Input is deep-frozen by the loop: every result
 * is a freshly built object, and no field is ever written back.
 *
 * Image handling: before dispatch, DSH itself projects files to handle text and
 * images to `textOnlyImageText` for models that declare text-only input. This
 * layer receives that projected history. For an image the model can accept,
 * the adapter pre-resolves bytes through the harness attachment service and
 * hands this layer a synchronous resolver; a forwarded image becomes an OpenAI
 * `image_url` part on the roles the wire tolerates (user, tool — the same role
 * set dsh's own pi-ai route admits). An offloaded occurrence keeps DSH's own
 * placeholder; only an unreadable or unavailable image degrades to our honest
 * fallback text. Silently dropping it would make the model lie about what it
 * sees. Do not add a second file or text-only projection here.
 */

const IMAGE_PLACEHOLDER = '[image attached to this message; not forwarded by the bridge]'

function blocksOf(content) {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : []
  return Array.isArray(content) ? content : []
}

/** Resolver answer for one image block, falling back to the generic placeholder. */
function imageText(block, served) {
  return typeof served?.text === 'string' ? served.text : IMAGE_PLACEHOLDER
}

function blocksToText(blocks, resolveImage) {
  const parts = []
  for (const block of blocksOf(blocks)) {
    if (block.type === 'text') parts.push(block.text ?? '')
    else if (block.type === 'image') parts.push(imageText(block, resolveImage?.(block)))
    // Files are already DSH handle text by the time they reach an adapter.
    // reasoning/tool-call/tool-addition/tool-removal are handled per-role, not as text
  }
  return parts.join('')
}

/**
 * The `Error: ` marker a tool-failure message carries so the model reads the
 * turn as a failure. Works on both projections of blocksToContent: the plain
 * string, and the parts array an image-bearing result produces (where the
 * naive string check used to drop the marker exactly when the failure showed
 * a screenshot).
 */
function withErrorPrefix(content) {
  if (typeof content === 'string') return `Error: ${content}`
  if (!Array.isArray(content)) return content
  const index = content.findIndex((part) => part?.type === 'text')
  if (index === -1) return [{ type: 'text', text: 'Error: the tool failed without a text message' }, ...content]
  return content.map((part, i) => (i === index ? { ...part, text: `Error: ${part.text ?? ''}` } : part))
}

/**
 * Content projection for image-bearing roles. String content exactly as before
 * when nothing can be forwarded; a parts array only once an image actually
 * resolves, so text-only traffic stays byte-identical to the pre-vision wire.
 * @param resolveImage - (block) => { url } | { text } | undefined, see toWireMessages.
 */
function blocksToContent(blocks, resolveImage) {
  const list = blocksOf(blocks)
  const served = new Map()
  for (const block of list) {
    if (block.type === 'image') served.set(block, resolveImage?.(block))
  }
  const hasForwardable = [...served.values()].some((answer) => typeof answer?.url === 'string')
  if (!hasForwardable) {
    return blocksToText(list, resolveImage ? (block) => served.get(block) : undefined)
  }
  const parts = []
  let text = ''
  const flush = () => {
    if (text) {
      parts.push({ type: 'text', text })
      text = ''
    }
  }
  for (const block of list) {
    if (block.type === 'text') text += block.text ?? ''
    else if (block.type === 'image') {
      const answer = served.get(block)
      if (typeof answer?.url === 'string') {
        flush()
        parts.push({ type: 'image_url', image_url: { url: answer.url } })
      } else {
        text += imageText(block, answer)
      }
    }
    // reasoning/tool-call blocks are handled per-role elsewhere, never as content parts
  }
  flush()
  return parts
}

/**
 * @param options - dsh GenerateOptions (never mutated).
 * @param resolveImage - optional (block) => { url: string } to forward one
 * image block as a data URL, { text: string } to render it with honest text,
 * or undefined for the generic placeholder. Absent resolver = text-only bridge.
 * @returns {{ messages: object[] }} fresh wire messages: the leading one-shot
 * `system` string first, then every `system` message the transcript carries
 * hoisted up in transcript order, then the conversation untouched.
 */
export function toWireMessages(options, resolveImage) {
  // Every system message lands before the conversation: the OpenAI wire
  // admits the role only ahead of the first user/assistant turn, and a
  // mid-array one trips the core's system-first validation and kills the
  // whole session. dsh re-renders its system prompt mid-session - a persona
  // change, a runtime-context refresh - and keeps the refreshed `system`
  // message INSIDE retained history, so its position must not be preserved.
  // Transcript order among hoisted prompts is kept; an empty re-render adds
  // nothing, and a re-render byte-identical to a prompt already up front is
  // the same prompt.
  const lead = []
  if (typeof options.system === 'string' && options.system.length > 0) {
    lead.push({ role: 'system', content: options.system })
  }
  const body = []
  for (const message of options.messages ?? []) {
    const blocks = blocksOf(message.content)
    switch (message.role) {
      case 'system': {
        const text = blocksToText(blocks, resolveImage)
        if (text && !lead.some((entry) => entry.content === text)) lead.push({ role: 'system', content: text })
        break
      }
      case 'user':
      case 'developer':
        // The wire has no developer role; instruction-shaped context stays model-visible as user text.
        body.push({ role: 'user', content: blocksToContent(blocks, resolveImage) })
        break
      case 'assistant': {
        let text = ''
        const reasoningParts = []
        const toolCalls = []
        for (const block of blocks) {
          if (block.type === 'text') text += block.text ?? ''
          else if (block.type === 'reasoning') reasoningParts.push(block.text ?? '')
          else if (block.type === 'tool-call') {
            toolCalls.push({
              id: block.id,
              type: 'function',
              function: { name: block.name, arguments: block.arguments ?? '' },
            })
          }
        }
        const wire = { role: 'assistant', content: text }
        if (reasoningParts.length > 0) wire.reasoning = reasoningParts.join('\n\n')
        if (toolCalls.length > 0) wire.tool_calls = toolCalls
        body.push(wire)
        break
      }
      case 'tool': {
        // Images in tool results (read_image, screenshots) forward as parts,
        // mirroring dsh's own pi-ai route, which admits user and tool images.
        const text = blocksToContent(blocks, resolveImage)
        body.push({
          role: 'tool',
          tool_call_id: message.toolCallId,
          content: message.isError ? withErrorPrefix(text) : text,
        })
        break
      }
      default:
        // Unknown roles are merge-extensible upstream; forwarding a guessed shape would corrupt the history.
        break
    }
  }
  return { messages: [...lead, ...body] }
}

/** dsh ToolSchema[] → core RequestTool[] (`parameters` is the harness name for `inputSchema`). */
export function toRequestTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters,
  }))
}
