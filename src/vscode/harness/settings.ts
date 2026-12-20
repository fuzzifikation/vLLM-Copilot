/**
 * The harness's own settings (`vllm-copilot.harness.*`). The model registry is NOT mirrored here: it lives in
 * `vllm-copilot.servers` / `vllm-copilot.models`, and this extension owns both
 * sides, so the registry readers are `state/config.ts` and the core types.
 * Duplicating the registry under a second key would only create a second truth
 * to fall out of sync.
 *
 * Neither is anything dsh's own UI already offers (standing ruling 12 in
 * `docs/harness.md`). The default model, the title model and its output budget,
 * the any-to-any subagent authorization and Computer Use all used to be keys
 * here, and every one of them had a live counterpart in the harness's settings
 * pages - pages whose writes our generated layer then overruled at the next
 * start. Deleting the keys made those pages true. Do not re-add one without
 * checking that dsh has no setting for it: the test is `--dump-config` plus the
 * plugin's own config schema, because the fields a row declares are exactly
 * what that UI projects.
 */
import * as vscode from 'vscode'
import { isSafeVersionSpec } from './runtime.js'

export interface AuxChoice {
  modelId?: string
  maxTokens?: number
}

export interface BridgeSettings {
  dshVersion: string
  /**
   * Which model writes a session summary. dsh has no compaction model or budget to
   * set anywhere in its UI (`@deepseek-ai/dsh-compaction` names a model only as a
   * call option), so this one has nothing to shadow.
   */
  compaction: AuxChoice
  /** Grace for in-flight harness requests before a config-restart lands. */
  drainTimeoutSeconds: number
  /**
   * Harness personality FILE: either a NATIVE persona template (`prefix` /
   * `suffix` / `replaceIdentity`, applied by the persona plugin inside dsh's own
   * prompt assembly, so it reaches EVERY provider including `github-copilot`
   * models) or a dormant find/replace rules file (`{ meta, rules }`, applied on
   * the wire and therefore only to requests crossing our `vllmc` transport).
   * The resolver classifies the file and routes it accordingly. Empty =
   * Default = the upstream dsh prompt untouched. This is the harness's OWN
   * choice - Copilot's per-model personality /
   * systemMessageReplacementsFile never flow here, and vice versa.
   */
  personalityFile: string
  /**
   * Harness voice preset NAME (bundled, portable): one of the shipped voices
   * in the extension's own `harness-personalities/` dir, each one a NATIVE
   * persona template resolved to this install's file at every load - so the
   * voice lands in dsh's system prompt for every provider, not only for the
   * models that route through us. Empty = no preset. When both this and
   * personalityFile are set, the preset name wins; Default clears both.
   * Copilot's per-model `personality` is a DIFFERENT setting and never read here.
   */
  personality: string
  /** Harness system-prompt recording. The live switch is the on-disk consent
   *  marker; this setting is its persistent truth, seeded into the marker at
   *  prepare and written to the marker immediately on change. */
  captureSystemMessages: boolean
}

function seconds(value: unknown, fallback: number, min: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min ? value : fallback
}

/**
 * The version spec ends up inside an `npm install` command line, so a stray
 * quote or semicolon in the setting must degrade to the bundled version instead
 * of becoming shell syntax.
 */
function safeVersionSpec(value: unknown): string {
  const spec = typeof value === 'string' ? value.trim() : ''
  return spec && isSafeVersionSpec(spec) ? spec : ''
}

function auxChoice(modelId: unknown, maxTokens: unknown): AuxChoice {
  const choice: AuxChoice = {}
  if (typeof modelId === 'string' && modelId.trim()) choice.modelId = modelId.trim()
  // Floor of 1, matching buildSnapshot: a sub-1 budget must never become 0.
  if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) choice.maxTokens = Math.max(1, Math.floor(maxTokens))
  return choice
}

export function readBridgeSettings(cfg = vscode.workspace.getConfiguration('vllm-copilot.harness')): BridgeSettings {
  return {
    dshVersion: safeVersionSpec(cfg.get<string>('dshVersion')),
    compaction: auxChoice(cfg.get('compactionModel'), cfg.get('compactionMaxTokens')),
    drainTimeoutSeconds: seconds(cfg.get('drainTimeoutSeconds'), 120, 0),
    personalityFile: cfg.get<string>('personalityFile')?.trim() ?? '',
    personality: cfg.get<string>('personality')?.trim() ?? '',
    captureSystemMessages: cfg.get<boolean>('captureSystemMessages') === true,
  }
}
