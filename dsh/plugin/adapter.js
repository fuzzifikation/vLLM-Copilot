/**
 * The real LlmAdapter: harness GenerateOptions in, core request path out,
 * StreamChunk back. All model behavior (params, modes, budgets, headers,
 * routing, personalities) comes from the vLLM-Copilot snapshot, ruling 6;
 * the harness never reaches a backend directly and dsh `compat` stays unset.
 */
import { LlmAdapter, LlmError, isContextWindowExceededError, isQuotaExceededError, offloadedImageText } from '@deepseek-ai/dsh-llm'
import path from 'node:path'
import { toWireMessages, toRequestTools } from './project.js'
import { toDshUsage, sumDshUsages, writeUsageRecord } from './usage-convert.js'
import { activeTracker } from './active.js'

const PROVIDER = 'vllmc'

/** The one modality rule, so the catalog and the resolved route can never disagree. */
function modalitiesOf(imageInput) {
  return imageInput === true ? ['text', 'image'] : ['text']
}

export function createVllmcAdapter({ core, snapshot, deps = {} }) {
  const log = deps.log ?? { appendLine: () => {} }
  const outboxDir = deps.outboxDir
  const activeDir = deps.activeDir ?? (outboxDir ? path.join(path.dirname(outboxDir), 'active') : '')
  const active = activeTracker(activeDir, log)
  const chatTransport = new core.ChatTransport(log)
  const transport = {
    chatCompletionStream: (model, messages, options, signal, serverConfig) =>
      chatTransport.stream(model, messages, options, signal, serverConfig),
  }

  // Rules are loaded per request through the core's mtime+size cache: a save
  // to the personality file changes the next request, no restart and no
  // restart-lie. The file path itself is frozen at snapshot init (that half
  // converges with the drained restart, which the editor discloses).
  async function personality() {
    if (!snapshot.personalityFile) return []
    try {
      return await core.loadPromptReplacements(snapshot.personalityFile)
    } catch (err) {
      // A broken personality file must not eat the user's turn: warn and run
      // the prompt untouched (the Copilot pipeline's degradation doctrine).
      log.appendLine(`personality rules could not load from ${snapshot.personalityFile} (${err?.name === 'SyntaxError' ? 'invalid JSON' : (err?.code ?? 'invalid rules')}); sending the prompt untouched`)
      return []
    }
  }

  function entryFor(modelId) {
    const entry = snapshot.config.models.find((m) => m.id === modelId)
    if (!entry) {
      throw new LlmError(`model '${modelId}' is not in the vLLM-Copilot snapshot`, 'INVALID_ARGS')
    }
    const server = snapshot.config.servers.find((s) => s.id === entry.server)
    if (!server) {
      throw new LlmError(`model '${modelId}' references server '${entry.server}', absent from the snapshot`, 'INVALID_ARGS')
    }
    return { entry, server }
  }

  async function describe(modelId, selectedMode) {
    const { entry } = entryFor(modelId)
    const wireId = entry.vllmModelId ?? entry.id
    // The server facts come from the core's ONE resolver, not from the raw
    // registry entry: `resolveServer` normalizes the stored URL (a base copied
    // as `https://host/v1/` would otherwise probe `/v1/v1/models`) and
    // sanitizes the headers, so the context probe and `assembleRequest`'s
    // request path can never disagree about where the model lives. An entry
    // with no usable URL is unreachable by design - a classified error beats
    // silently posting the entry's credentials to the localhost sentinel.
    const resolved = core.resolveServer(entry.server, snapshot.config.servers)
    if (!resolved) {
      throw new LlmError(`model '${modelId}' server '${entry.server}' has no usable serverUrl`, 'INVALID_ARGS')
    }
    const limits = await core.resolveRuntimeLimits(
      resolved.serverType,
      resolved.serverUrl,
      resolved.requestHeaders,
      wireId,
      entry.contextWindow,
    )
    return core.describeModel({
      wireId,
      contextWindow: limits.contextWindow,
      serverType: resolved.serverType,
      override: entry,
      reportedMaxOutputTokens: limits.maxOutputTokens,
      selectedMode,
    })
  }

  /**
   * Pre-resolve the request's image blocks into data URLs keyed by attachment
   * id, the way dsh's own routes do it: bytes come only from the durable
   * attachment service, never from a path the message text could name. A
   * vision-declared model without a visible service, or one unreadable
   * attachment, degrades that occurrence to honest placeholder text — the wire
   * shape the bridge shipped before vision existed, never a silent drop.
   */
  async function collectImageDataUrls(options, allowImages, signal) {
    const urls = new Map()
    if (allowImages !== true) return urls
    const refs = new Map()
    for (const message of options.messages ?? []) {
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === 'image' && block.offloaded !== true && block.attachment?.attachmentId) {
          refs.set(block.attachment.attachmentId, block.attachment)
        }
      }
    }
    if (refs.size === 0) return urls
    const attachments = deps.resolveAttachments?.()
    if (!attachments) {
      log.appendLine(`${refs.size} image(s) in request but no attachment service is visible to the plugin; projecting placeholder text`)
      return urls
    }
    for (const [id, ref] of refs) {
      try {
        const stored = await attachments.readImage(ref, signal)
        urls.set(id, `data:${stored.ref.mediaType};base64,${Buffer.from(stored.data).toString('base64')}`)
      } catch (err) {
        log.appendLine(`image ${id} could not be read (${err?.message ?? err}); projecting placeholder text`)
      }
    }
    return urls
  }

  /** The synchronous per-block answers project.js renders from. */
  function imageResolverFrom(urls) {
    return (block) => {
      if (block.offloaded === true && block.attachment) {
        return { text: offloadedImageText(block.attachment) }
      }
      const url = urls.get(block.attachment?.attachmentId)
      return url ? { url } : undefined
    }
  }

  function mapError(err) {
    if (err instanceof LlmError) return err
    const message = err?.message ?? String(err)
    let code = 'REQUEST_FAILED'
    if (err?.name === 'AbortError') code = 'ABORTED'
    else if (isContextWindowExceededError(message)) code = 'CONTEXT_WINDOW_EXCEEDED'
    else if (isQuotaExceededError(message)) code = 'QUOTA'
    else if (/\b401\b|\b403\b|unauthorized|forbidden|invalid api key|authentication/i.test(message)) code = 'AUTH'
    else if (/\b429\b|rate.?limit|too many requests/i.test(message)) code = 'RATE_LIMIT'
    return new LlmError(message, code, { cause: err })
  }

  return new (class VllmcLlmAdapter extends LlmAdapter {
    providerInfo(provider) {
      return { id: provider, name: 'vLLM-Copilot' }
    }

    async listModels(_provider) {
      return snapshot.config.models.map((model) => ({
        provider: PROVIDER,
        id: model.id,
        name: model.displayName ?? model.id,
        inputModalities: modalitiesOf(model.capabilities?.imageInput),
      }))
    }

    async resolveModel(_provider, model) {
      // Session create resolves through here; a dead server must surface as a
      // dsh-classified provider error, not as a raw core probe exception that
      // reads as a plugin crash (the plan's error-translation duty).
      let descriptor
      try {
        descriptor = await describe(model)
      } catch (err) {
        throw mapError(err)
      }
      return {
        provider: PROVIDER,
        id: model,
        name: descriptor.name,
        inputModalities: modalitiesOf(descriptor.capabilities?.imageInput),
        context: { contextWindow: descriptor.contextWindow },
        // No `defaultMaxTokens` - the harness is never told an output budget.
        // dsh materializes a reported cap into every request config (reserves
        // it in the compaction math and echoes it back as options.maxTokens),
        // and an output cap is exactly what this route must not carry: vLLM
        // grows the response into the remaining context, and compaction keeps
        // its own headroom. Explicit budgets live gateway-side only.
        reasoning: descriptor.modeNames
          ? {
              efforts: descriptor.modeNames.map((mode) => ({ id: mode, name: mode })),
              defaultEffort: descriptor.defaultMode,
            }
          : undefined,
      }
    }

    async *stream(options) {
      // Marker spans the whole turn so the bridge's restart drain sees it, and
      // clears in `finally` even when dsh aborts or the generator is closed
      // early (a `.return()` on the generator still runs the finally).
      const done = active.begin({ model: options.model, purpose: options.purpose ?? null, sessionId: options.sessionId ?? null })
      try {
        yield* this.runStream(options)
      } finally {
        done()
      }
    }

    async *runStream(options) {
      const signal = options.signal ?? new AbortController().signal
      try {
        // Auxiliary calls (session titles, compaction) must not burn the session's
        // big model: the snapshot aims them explicitly and they stay metered.
        const aux = options.purpose ? snapshot.aux?.[options.purpose] : undefined
        const modelId = aux?.modelId ?? options.model ?? snapshot.defaultModelId
        // dsh reasoningEffort is the mode picker; absent, the snapshot's default
        // mode applies (ruling 6: model behavior is ours, not the harness's).
        const { entry } = entryFor(modelId)
        const modeNames = entry.modelModes ? Object.keys(entry.modelModes) : undefined
        const defaultMode = modeNames
          ? (entry.defaultMode && modeNames.includes(entry.defaultMode) ? entry.defaultMode : modeNames[0])
          : undefined
        const selectedMode = options.reasoningEffort ?? defaultMode

        const descriptor = await describe(modelId, selectedMode)

        // Bytes before projection: the attachment service is the only source,
        // and only for a model whose registry capability says it can see.
        const imageUrls = await collectImageDataUrls(options, descriptor.capabilities?.imageInput, signal)
        const { messages } = toWireMessages(options, imageResolverFrom(imageUrls))
        const rules = await personality()
        // Capture pre/post and matched rules for every non-empty system
        // message - rules or no rules, so a Default session's recording still
        // shows what upstream actually sent. The recorder owns consent (flag +
        // queue gate) and the per-pid target; failure here never eats the turn.
        const captureEntries = []
        for (const message of messages) {
          if (message.role !== 'system' || typeof message.content !== 'string' || !message.content) continue
          if (!rules.length) {
            captureEntries.push({ receivedContent: message.content, deliveredContent: message.content, rulesApplied: [] })
            continue
          }
          const received = message.content
          const applied = core.applyPromptReplacements(received, rules)
          message.content = applied.result
          captureEntries.push({ receivedContent: received, deliveredContent: applied.result, rulesApplied: applied.matchedRuleNames })
        }
        if (captureEntries.length > 0 && deps.capture) {
          Promise.resolve(deps.capture(captureEntries)).catch((err) =>
            log.appendLine(`system prompt capture failed (${err?.message ?? err}); recording skipped - the replacements already applied to the delivered prompt stand`),
          )
        }

        const runtimeOptions = {}
        if (typeof options.temperature === 'number') runtimeOptions.temperature = options.temperature
        if (Array.isArray(options.stop) && options.stop.length > 0) runtimeOptions.stop = options.stop

        const assembled = core.assembleRequest(
          {
            modelId,
            selectedMode,
            openaiMessages: messages,
            runtimeOptions,
            tools: toRequestTools(options.tools),
            toolModeRequired: false,
            fixEmptyToolParameters: snapshot.fixEmptyToolParameters ?? true,
            advertisedMaxOutputTokens: descriptor.maxOutputTokens,
          },
          snapshot.config,
          log,
        )

        // Output budget. For the main conversation it stays gateway-owned and dsh
        // never decides it (options.maxTokens is deliberately not read for a
        // conversation request): we report no cap, vLLM grows the response into
        // the remaining context, and compaction keeps its own headroom.
        // Auxiliary calls are the opposite case, and the asymmetry is deliberate.
        // dsh's own plugins state their budgets and pass them on the request -
        // `session-title-llm` sends its `maxOutputTokens`, 4096 by default, which
        // is a setting the user can change in dsh's own UI - so that number is
        // honoured rather than discarded. Our remaining purpose budget (the
        // compaction model, the one aux purpose dsh offers no setting for) wins
        // over it only because somebody asked for it in this product.
        // - the model config's own mode/defaultParams `max_tokens` still
        //   applies (ruling 6: snapshot config decides model behavior),
        //   probed through the core's own resolver with an unclamped sentinel
        //   so this adapter never re-implements the layering;
        // - a server-reported hard output ceiling (e.g. OpenRouter) still
        //   rides as assembled: upstream providers reject above their cap;
        // - otherwise max_tokens is OMITTED: an unset output budget on vLLM is
        //   exactly "grow into the remaining context", and the prompt guard
        //   still reserves the advertised room on the input side.
        const sentinel = Number.MAX_SAFE_INTEGER
        const probeMode = modeNames && !modeNames.includes(selectedMode) ? defaultMode : selectedMode
        const configuredTokens = core.resolveMaxTokensForRequest(entry, probeMode, sentinel)
        const auxBudget = aux?.maxTokens ?? (options.purpose ? options.maxTokens : undefined)
        if (auxBudget) {
          const auxCeiling = descriptor.reportedMaxOutputTokens ?? sentinel
          assembled.mergedOptions.max_tokens = Math.min(
            Math.max(1, Math.floor(auxBudget)),
            Math.max(1, descriptor.contextWindow - 1),
            auxCeiling,
          )
        } else if (configuredTokens === sentinel && descriptor.reportedMaxOutputTokens === undefined) {
          delete assembled.mergedOptions.max_tokens
        }

        const state = core.createExecutionState(Date.now())
        const iterator = core.executeChatRequest(
          {
            transport,
            modelId,
            vllmModelId: assembled.vllmModelId,
            openaiMessages: assembled.openaiMessages,
            mergedOptions: assembled.mergedOptions,
            serverConfig: assembled.serverConfig,
            // Per model, through the core's own resolver: `autoContinueRetries`
            // is model config (ruling 6), and the core default (1) applies when
            // an entry omits it. A snapshot-wide knob would let one model's
            // setting silently govern every other one.
            maxRetries: core.resolveModelSettings(entry).autoContinueRetries,
            signal,
            log,
            limits: {
              wireModelId: assembled.wireModelId,
              contextWindow: descriptor.contextWindow,
              maxInputTokens: descriptor.maxInputTokens,
              maxOutputTokens: descriptor.maxOutputTokens,
            },
          },
          state,
        )

        let index = -1
        let textBlock = null
        let reasoningBlock = null
        // The core emits attemptCompletion per attempt that ended with usage,
        // and every one of those is a billed model call: each gets its own
        // outbox record, written the moment it is final so a later retry
        // failure cannot eat earlier metering. The dsh usage chunk sums them,
        // because the harness shows one turn, not the core's retry algebra.
        const completions = []
        for await (const event of iterator) {
          if (core.isAttemptCompletionEvent(event)) {
            completions.push(event.attemptCompletion)
            if (outboxDir) {
              writeUsageRecord(outboxDir, {
                sessionId: options.sessionId,
                purpose: options.purpose,
                model: modelId,
                wireModelId: assembled.wireModelId,
                lastRequest: event.attemptCompletion.lastRequest,
                elapsedMs: event.attemptCompletion.elapsedMs,
              })
            }
            continue
          }
          if ('attemptRestart' in event) {
            // The core abandoned this attempt and re-asks the model (empty-
            // response nudge, colon continuation, mid-stream replay). What
            // streamed so far is final and stays on screen, same as the core's
            // own Copilot consumer; the marker is the ONLY close signal when
            // the relay sent no usage. Close open blocks so the retry's deltas
            // open their own instead of merging into abandoned text.
            for (const block of [reasoningBlock, textBlock]) {
              if (block) {
                yield {
                  type: 'block-end',
                  index: block.index,
                  block: { type: block === reasoningBlock ? 'reasoning' : 'text', text: block.text },
                }
              }
            }
            reasoningBlock = null
            textBlock = null
            continue
          }
          if (event.error) throw new Error(`Server error (mid-stream): ${event.error}`)

          if (event.reasoning_content) {
            if (!reasoningBlock) {
              reasoningBlock = { index: ++index, text: '' }
              yield { type: 'block-start', index: reasoningBlock.index, blockType: 'reasoning' }
            }
            reasoningBlock.text += event.reasoning_content
            yield { type: 'reasoning-delta', index: reasoningBlock.index, text: event.reasoning_content }
          }
          if (event.content) {
            if (!textBlock) {
              textBlock = { index: ++index, text: '' }
              yield { type: 'block-start', index: textBlock.index, blockType: 'text' }
            }
            textBlock.text += event.content
            yield { type: 'text-delta', index: textBlock.index, text: event.content }
          }
          for (const call of event.finishedToolCalls ?? []) {
            const toolIndex = ++index
            yield { type: 'block-start', index: toolIndex, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index: toolIndex, id: call.id, name: call.name, argumentsDelta: call.arguments }
            yield {
              type: 'block-end',
              index: toolIndex,
              block: { type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments },
            }
          }
        }

        for (const block of [reasoningBlock, textBlock]) {
          if (block) {
            yield {
              type: 'block-end',
              index: block.index,
              block: { type: block === reasoningBlock ? 'reasoning' : 'text', text: block.text },
            }
          }
        }

        if (completions.length > 0) {
          yield { type: 'usage', usage: sumDshUsages(completions.map((c) => toDshUsage(c.usage))) }
        }

        if (signal.aborted) {
          yield {
            type: 'finish',
            reason: { kind: 'aborted', failure: { message: 'request aborted', code: 'ABORTED' } },
          }
          return
        }
        const finishReason = state.outcome.finishReason
        yield {
          type: 'finish',
          reason:
            finishReason === 'length'
              ? { kind: 'max-tokens' }
              : state.outcome.hadToolCalls
                ? { kind: 'tool-calls' }
                : { kind: 'stop' },
        }
      } catch (err) {
        if (signal.aborted || err?.name === 'AbortError') {
          yield {
            type: 'finish',
            reason: { kind: 'aborted', failure: { message: 'request aborted', code: 'ABORTED' } },
          }
          return
        }
        throw mapError(err)
      }
    }
  })()
}
