/**
 * Default any-to-any subagent model authorization for the DeepSeek Harness.
 *
 * Vanilla dsh leaves `subagent-model-selection-settings` off (`enabled: false`),
 * locking every subagent to the parent session's exact `provider/model`. That
 * means a session led by e.g. a GitHub Copilot model cannot delegate work to a
 * local `vllmc` model (or any other configured provider) until the user opens
 * Plugins -> Official -> Subagent and manually checks every model.
 *
 * This sibling plugin enables any-to-any delegation by default across EVERY
 * registered provider in `ctx.llm` (`vllmc` local + OpenRouter, `github-copilot`,
 * and any BYOK provider added in dsh's Models settings) while staying completely
 * deferential to user overrides:
 *
 *   1. If the user explicitly saved an override for
 *      `subagent-model-selection-settings` in Plugins -> Official -> Subagent
 *      (whether turning it OFF or curating a per-model allowlist), this plugin
 *      does nothing and dsh's own `SubagentModelSelectionConfig` enforces the
 *      user's exact GUI choice.
 *   2. If the snapshot carries `subagentAllowAllByDefault: false` (the VS Code
 *      opt-out setting), this plugin does nothing and vanilla dsh behavior
 *      applies.
 *   3. Otherwise, on every fresh top-level session (`agent/created`, prepended
 *      so it runs before `SubagentModelSelectionConfig` in the serial chain),
 *      this plugin queries `ctx.llm.listProviders()` + `ctx.llm.listModels()`
 *      live and records all advertised `{ provider, model }` routes on the
 *      session's `subagent/model-selection-policy` event. Child sessions inherit
 *      the policy through dsh's own `SubagentModelSelectionConfig`.
 *
 * Sibling bundle entry (`@fuzzifikation/dsh-adapter-vllmc/subagent-models`),
 * zero `@deepseek-ai/*` runtime imports: a failure here can never take chat
 * routing down with it.
 */
import { readFileSync } from 'node:fs'
import { snapshotPathFrom } from './snapshot.js'

export const SUBAGENT_SETTINGS_ID = 'subagent-model-selection-settings'
export const POLICY_EVENT_TYPE = 'subagent/model-selection-policy'

export const inject = ['llm']

/**
 * Whether any-to-any default is enabled in the current snapshot. Absent file,
 * unreadable JSON, or omitted field all default to `true` (so standalone dsh
 * without a bridge snapshot gets any-to-any by default; only an explicit
 * `false` opts out).
 */
export function isAllowAllByDefault(snapshotFile = snapshotPathFrom()) {
  try {
    const parsed = JSON.parse(readFileSync(snapshotFile, 'utf8'))
    return parsed?.subagentAllowAllByDefault !== false
  } catch {
    return true
  }
}

/**
 * True when the user explicitly saved a profile-level override for
 * `subagent-model-selection-settings` in `cordis.patch.yml` (e.g. via
 * Plugins -> Official -> Subagent -> Save). Any explicit override — whether
 * `enabled: false` or a custom `allowedModels` subset — beats our default.
 */
export function hasUserSubagentOverride(ctx) {
  let configEditor
  try {
    configEditor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined
  } catch {
    return false
  }
  if (!configEditor || typeof configEditor.configuration !== 'function') return false
  try {
    const row = configEditor.configuration().find((item) => item?.entry?.options?.id === SUBAGENT_SETTINGS_ID)
    return Boolean(row && row.override && typeof row.override === 'object' && Object.keys(row.override).length > 0)
  } catch {
    return false
  }
}

const CONVERSATION_EVENTS = new Set(['turn/start', 'user/message', 'assistant/message'])

/** True when a session log already carries a recorded subagent model policy. */
function hasRecordedPolicy(session) {
  const count = typeof session?.seq === 'number' ? session.seq : 0
  if (typeof session?.eventAt !== 'function') return false
  for (let i = 0; i < count; i++) {
    if (session.eventAt(i)?.type === POLICY_EVENT_TYPE) return true
  }
  return false
}

/**
 * True when a session already carries conversation history (at least one turn
 * or message) or is a seeded/forked history. A blank top-level draft created
 * before an upgrade/restart and resumed with only permission/seed markers has
 * never run a turn, so authorizing it on resume avoids stranding users who
 * type straight into the restored "New Chat" tab after a reload.
 */
function hasConversationStarted(session) {
  if (session?.header?.isSeeded === true) return true
  if (typeof session?.inheritedEventCount === 'number' && session.inheritedEventCount > 0) return true
  const count = typeof session?.seq === 'number' ? session.seq : 0
  if (typeof session?.eventAt !== 'function') return session?.firstLiveSeq !== 0
  for (let i = 0; i < count; i++) {
    if (CONVERSATION_EVENTS.has(session.eventAt(i)?.type)) return true
  }
  return false
}

/**
 * Enumerate every currently advertised `{ provider, model }` route across all
 * registered `ctx.llm` providers. A single failing provider is logged and
 * skipped so it never blocks healthy providers from being authorized.
 */
export async function collectAllLiveRoutes(llm, logger) {
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return []
  const providers = llm.listProviders()
  const seen = new Set()
  const routes = []
  for (const provider of providers ?? []) {
    const providerId = typeof provider?.id === 'string' ? provider.id : ''
    if (!providerId) continue
    let models
    try {
      models = await llm.listModels(providerId)
    } catch (err) {
      logger?.warn(`vllmc subagent-models: could not list models for provider "${providerId}" (${err?.message ?? err}); skipping`)
      continue
    }
    for (const model of models ?? []) {
      const modelId = typeof model?.id === 'string' ? model.id : ''
      if (!modelId) continue
      const key = `${providerId}\0${modelId}`
      if (seen.has(key)) continue
      seen.add(key)
      routes.push({ provider: providerId, model: modelId })
    }
  }
  return routes
}

/**
 * Handle one serial `agent/created` event for any-to-any default authorization.
 * Exported for direct unit testing without booting Cordis.
 */
export async function authorizeFreshSession(ctx, agent, snapshotFile = snapshotPathFrom()) {
  const target = agent?.session
  if (!target) return
  // Child subagent sessions inherit their parent's policy via dsh's own
  // SubagentModelSelectionConfig; only unstarted top-level sessions need a policy.
  if (target.header?.origin === 'subagent') return
  if (hasConversationStarted(target)) return
  if (hasRecordedPolicy(target)) return
  if (!isAllowAllByDefault(snapshotFile)) return
  if (hasUserSubagentOverride(ctx)) return

  const routes = await collectAllLiveRoutes(ctx.llm, ctx.logger)
  if (routes.length === 0) return
  target.append(POLICY_EVENT_TYPE, { allowedModels: routes })
}

export function apply(ctx) {
  const file = snapshotPathFrom()
  // `prepend: true` places this listener ahead of SubagentModelSelectionConfig
  // in dsh-agent's serial `agent/created` chain so the full live route list
  // lands before the static base list when the user has not overridden
  // Plugins -> Official -> Subagent.
  ctx.on(
    'agent/created',
    async ({ agent }) => {
      try {
        await authorizeFreshSession(ctx, agent, file)
      } catch (err) {
        ctx.logger?.warn(`vllmc subagent-models: could not record default subagent routes (${err?.message ?? err})`)
      }
    },
    { prepend: true },
  )
  ctx.logger?.info('vllmc subagent-models registered: any-to-any subagent model selection enabled by default (override in Plugins -> Official -> Subagent)')
}
