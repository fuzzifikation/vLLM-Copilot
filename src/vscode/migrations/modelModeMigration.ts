import * as vscode from 'vscode';
import { isDeepStrictEqual } from 'node:util';
import {
  resolveConfigId,
  resolveRequestParams,
  resolveServerType,
  resolveVllmModelId,
  type ModelConfig,
} from '../../core/config/config.js';
import { findPresetForModel, loadModelPresets } from '../commands/presets.js';
import { effectiveWriteTarget, readModels, readServers, writeModels } from '../state/configStore.js';
import { isCopilotHarnessEffort, LEGACY_MODEL_MODE_SLUGS, readCopilotHarnessMapping, type CopilotHarnessMapping } from '../state/config.js';

/**
 * Completion marker, per settings scope. The value is the extension VERSION
 * that last ran the migration, not a bare `done`: the rename table and the
 * bundled preset mappings are CODE, so a release that changes them has to reach
 * users whose marker is already filled in (a 1.38.2 rename wave gated behind a
 * marker 1.38.0 wrote would simply never run). The rewrite is idempotent, and
 * the notification only fires when something actually changed.
 */
const MIGRATION_FLAG = 'vllmCopilot.modelModeMigration';

function extensionVersion(context: vscode.ExtensionContext): string | undefined {
  const packageJSON = context.extension?.packageJSON as { version?: string } | undefined;
  return packageJSON?.version;
}

const REASONING_CONTROL_KEYS = ['reasoning_effort', 'chat_template_kwargs', 'reasoning'] as const;

/**
 * The `reasoning_effort` string a mode sends on the wire after the params
 * layering (top-level or `chat_template_kwargs`), exactly as authored —
 * `no_think` included — or undefined when the mode names no effort at all.
 * Shared by the rename promise test and the alias inference below: names
 * lie, parameters do not.
 */
function sentReasoningEffort(model: ModelConfig, name: string): string | undefined {
  const params = resolveRequestParams(model, name);
  const kwargs = params.chat_template_kwargs;
  const raw = typeof params.reasoning_effort === 'string'
    ? params.reasoning_effort
    : kwargs && typeof kwargs === 'object' && !Array.isArray(kwargs)
      ? (kwargs as Record<string, unknown>).reasoning_effort
      : undefined;
  return typeof raw === 'string' ? raw : undefined;
}

/**
 * Harness aliases derived from what each mode SENDS, never from its name.
 * `reasoning_effort` is the vLLM contract: a mode that sends `"xhigh"` IS
 * the xhigh rung whatever it is called — the same promise test the rename
 * pass applies before it renames. `no_think` is vLLM's own none. A mode that
 * declares no effort but sets `enable_thinking: false` is the none rung: the
 * template emits no thinking tokens, exactly what none promises. Modes that
 * declare nothing (pure sampling behavior) get nothing — `Think-Deep` means
 * xhigh on one model and high on another, so the name guess stays banned
 * (AGENTS.md ruling) and the finding goes to manual review instead. A rung
 * two modes both claim stays unaliased (the picker could not say which one
 * it picked), and a rung already worn as a mode name needs no alias.
 */
function inferHarnessAliases(model: ModelConfig): Record<string, string> {
  const modes = model.modelModes ?? {};
  const aliases: Record<string, string> = {};
  const ambiguous = new Set<string>();
  for (const name of Object.keys(modes)) {
    if (isCopilotHarnessEffort(name)) continue;
    const raw = sentReasoningEffort(model, name);
    let rung = raw === 'no_think' ? 'none'
      : typeof raw === 'string' && isCopilotHarnessEffort(raw) ? raw : undefined;
    if (rung === undefined && raw === undefined) {
      const kwargs = resolveRequestParams(model, name).chat_template_kwargs;
      if (kwargs && typeof kwargs === 'object' && !Array.isArray(kwargs)
        && (kwargs as Record<string, unknown>).enable_thinking === false) {
        rung = 'none';
      }
    }
    if (!rung || Object.hasOwn(modes, rung) || ambiguous.has(rung)) continue;
    if (Object.hasOwn(aliases, rung)) {
      delete aliases[rung];
      ambiguous.add(rung);
      continue;
    }
    aliases[rung] = name;
  }
  return aliases;
}

/** Offline identifier/mapping migration; only exact known old preset controls are repaired. */
export async function maybeRunModelModeMigration(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
): Promise<void> {
  try {
    const version = extensionVersion(context);
    const marker = version ?? 'done';
    // Per-scope completion marker plus its acknowledged-findings sibling
    // (`reviewed.<scope>`): the signatures the user has already been shown.
    // The list is replaced with the current findings every completed run, so
    // the toast fires only for genuinely new ones and a fixed finding's
    // signature drops out — a later regression is new again.
    const completionStates = {
      [vscode.ConfigurationTarget.Global]: { state: context.globalState, scope: 'user' },
      [vscode.ConfigurationTarget.Workspace]: { state: context.workspaceState, scope: 'workspace' },
      [vscode.ConfigurationTarget.WorkspaceFolder]: { state: context.workspaceState, scope: 'folder' },
    };
    let completionState = completionStates[effectiveWriteTarget('models')];
    if (completionState.state.get<string>(`${MIGRATION_FLAG}.${completionState.scope}`) === marker) return;
    if (readModels().length === 0) return;
    const presets = await loadModelPresets(context.extensionUri, { requireComplete: true });
    // Read again after the asynchronous file load; do not write an older settings snapshot.
    completionState = completionStates[effectiveWriteTarget('models')];
    if (completionState.state.get<string>(`${MIGRATION_FLAG}.${completionState.scope}`) === marker) return;
    const models = readModels();
    if (models.length === 0) return;
    const servers = readServers();
    const next = models.slice();
    // Manual-review findings as (model index, stable signature) pairs. The
    // index travels WITH the signature — ids are free-form text, so splitting
    // a signature back apart could merge two models into one toast. The
    // persisted list dedupes by signature; the toast counts by index.
    const reviewEntries: Array<{ index: number; sig: string }> = [];
    const repaired = new Set<number>();
    let changed = 0;

    for (const [index, model] of models.entries()) {
      // One manual-review finding, tagged with the stable signature the
      // acknowledged list persists (see completionStates above).
      const reviewItem = (reason: string): void => {
        reviewEntries.push({ index, sig: `${resolveConfigId(model) ?? ''}|${model.server ?? ''}|${reason}` });
      };
      const modes = model.modelModes;
      if (!modes) continue;
      if (typeof modes !== 'object' || Array.isArray(modes)) {
        output.appendLine(`[WARN] Mode migration: model "${model.id}" has malformed modes; kept unchanged.`);
        reviewItem('modelModes is malformed');
        continue;
      }
      const names = Object.keys(modes);
      if (names.length === 0) continue;
      const { effortByMode, warning } = readCopilotHarnessMapping(model);
      if (warning) {
        output.appendLine(`[WARN] Mode migration: ${warning} Model kept unchanged.`);
        reviewItem('copilotHarnessMapping is invalid');
        continue;
      }
      const targets = names.map(name => {
        // Follow the rename chain to its end (`Think (High)` -> `Think-High`
        // -> `high`), stopping on a cycle so a table typo cannot hang startup.
        let current = name;
        const seen = new Set([current]);
        for (;;) {
          const next = LEGACY_MODEL_MODE_SLUGS.get(current);
          if (!next || seen.has(next)) break;
          seen.add(next);
          current = next;
        }
        // An effort token is a promise about the request it sends, so only
        // rename into a token the mode actually sends. DeepSeek-V4.1-Flash's
        // old "Think-High" sends reasoning_effort "xhigh"; renaming it to
        // "high" would put that model in the wrong effort tier.
        if (current !== name && isCopilotHarnessEffort(current)) {
          const raw = sentReasoningEffort(model, name);
          const sent = raw === 'no_think' ? 'none' : raw;
          if (sent && sent !== current) {
            output.appendLine(`[INFO] Mode migration: model "${model.id}" keeps mode "${name}" — it sends reasoning_effort "${raw}", not "${current}".`);
            return name;
          }
        }
        return current;
      });
      if (new Set(targets).size !== targets.length) {
        output.appendLine(`[WARN] Mode migration: model "${model.id}" has a slug collision; kept unchanged.`);
        reviewItem('mode slug collision');
        continue;
      }
      const renames = new Map(names.flatMap((name, position) =>
        name === targets[position] ? [] : [[name, targets[position]] as const]));
      const updated: ModelConfig & { copilotHarnessMapping?: CopilotHarnessMapping } = { ...model };
      let modelChanged = renames.size > 0;
      if (modelChanged) {
        updated.modelModes = Object.fromEntries(Object.entries(modes).map(([name, params]) =>
          [renames.get(name) ?? name, params]));
        if (model.defaultMode && renames.has(model.defaultMode)) {
          updated.defaultMode = renames.get(model.defaultMode);
        }
      }

      const wireId = resolveVllmModelId(model);
      // OpenRouter discovery deliberately does not use bundled HF presets.
      const preset = resolveServerType(model, servers) !== 'openrouter' && wireId
        ? findPresetForModel(presets, wireId) : undefined;
      if (preset && updated.modelModes) {
        for (const [name, params] of Object.entries(preset.config.modelModes ?? {})) {
          let previous: Record<string, unknown> | undefined;
          if (preset.sourceFile === 'DeepSeek-V4-Pro.json' && name === 'none') {
            const { chat_template_kwargs: _controls, reasoning_effort: _effort, ...legacy } = params;
            previous = legacy;
          } else if (preset.sourceFile === 'Agents-A1-config.json') {
            const kwargs = params.chat_template_kwargs;
            if (kwargs && typeof kwargs === 'object' && 'enable_thinking' in kwargs && kwargs.enable_thinking === true) {
              previous = { ...params, chat_template_kwargs: { ...kwargs, preserve_thinking: true } };
            }
          }
          if (previous && isDeepStrictEqual(updated.modelModes[name], previous)) {
            const effective = resolveRequestParams(updated, name);
            if (REASONING_CONTROL_KEYS.some(key => !isDeepStrictEqual(effective[key], previous[key]))) {
              output.appendLine(`[WARN] Mode migration: model "${model.id}" mode "${name}" inherits custom reasoning controls; preset repair was skipped.`);
              reviewItem(`custom reasoning controls block the preset repair of mode "${name}"`);
              continue;
            }
            updated.modelModes = { ...updated.modelModes, [name]: params };
            repaired.add(index);
            modelChanged = true;
          }
        }
      }

      const hasMapping = 'copilotHarnessMapping' in model && model.copilotHarnessMapping !== undefined;
      if (hasMapping && renames.size > 0) {
        // Rewrite the aliases the user kept. An effort that now points at a
        // mode of its own name is dead config (the mode resolves without it),
        // so those entries are dropped rather than carried forward.
        const rewritten = [...effortByMode].flatMap(([name, effort]) => {
          const target = renames.get(name) ?? name;
          return target === effort ? [] : [[effort, target] as const];
        });
        if (rewritten.length > 0) {
          updated.copilotHarnessMapping = Object.fromEntries(rewritten);
        } else {
          delete updated.copilotHarnessMapping;
        }
      } else if (!hasMapping) {
        if (preset?.config.copilotHarnessMapping) {
          const mapping: Record<string, string> = {};
          const presetModel: ModelConfig = { ...preset.config, id: model.id, server: model.server };
          for (const [effort, name] of Object.entries(preset.config.copilotHarnessMapping)) {
            if (effort === name) continue; // a mode named after the effort needs no alias
            if (!Object.hasOwn(updated.modelModes ?? {}, name)) continue;
            const saved = resolveRequestParams(updated, name);
            const recommended = resolveRequestParams(presetModel, name);
            if (REASONING_CONTROL_KEYS.some(key =>
              !isDeepStrictEqual(saved[key], recommended[key]))) {
              output.appendLine(`[WARN] Mode migration: model "${model.id}" mode "${name}" has custom reasoning controls; no harness alias added for it.`);
              reviewItem(`custom reasoning controls block a harness alias for mode "${name}"`);
              continue;
            }
            mapping[effort] = name;
          }
          const candidate = { ...updated, copilotHarnessMapping: mapping };
          const checked = readCopilotHarnessMapping(candidate);
          if (checked.warning || checked.effortByMode.size === 0) {
            output.appendLine(`[WARN] Mode migration: model "${model.id}" needs a manual harness mapping${checked.warning ? `: ${checked.warning}` : '.'}`);
            reviewItem('needs a manual harness mapping');
          } else {
            updated.copilotHarnessMapping = mapping;
            modelChanged = true;
          }
        } else {
          // No bundled mapping exists to adopt (or no preset matches at all):
          // derive aliases from the parameters each mode sends instead. This
          // is the case the rename table deliberately abandoned — `Think-Deep`
          // names no rung, but the mode's OWN parameters state one, so the
          // aliases below transcribe the wire instead of guessing. The old
          // pass tested only "does any mode wear a rung name", which hid the
          // real invariant: the Copilot harness can only offer (and default
          // to) rungs it can name, so what matters is the DEFAULT. An
          // un-derivable default is exactly how a thinking model silently
          // woke up brain-dead with thinking defaulted to none, and now goes
          // to review instead of staying silent.
          const aliases = inferHarnessAliases(updated);
          const candidate = { ...updated, copilotHarnessMapping: aliases };
          const checked = readCopilotHarnessMapping(candidate);
          if (!checked.warning && checked.effortByMode.size > 0) {
            updated.copilotHarnessMapping = aliases;
            modelChanged = true;
            const derived = Object.entries(aliases).map(([effort, name]) => `${effort} → "${name}"`).join(', ');
            output.appendLine(`[INFO] Mode migration: model "${model.id}" added harness aliases from the reasoning_effort each mode sends: ${derived}.`);
          } else {
            const modesNow = updated.modelModes ?? {};
            const defaultName = updated.defaultMode && Object.hasOwn(modesNow, updated.defaultMode)
              ? updated.defaultMode
              : Object.keys(modesNow)[0];
            if (defaultName && !isCopilotHarnessEffort(defaultName)) {
              output.appendLine(`[WARN] Mode migration: model "${model.id}" default mode "${defaultName}" names no effort it sends and no alias covers it; the Copilot harness cannot offer it and defaults thinking to another rung. Author a copilotHarnessMapping for it.`);
              reviewItem(`default mode "${defaultName}" is not selectable in the Copilot harness`);
            } else if (Object.keys(modesNow).some(name => !isCopilotHarnessEffort(name))) {
              // A Local-only modes map with no matching bundled preset stays a
              // LEGITIMATE configuration (model-configs/README.md): Local shows
              // every mode by name, and the contract still refuses to invent
              // aliases a mode's parameters do not state. The Output line is
              // the honest trace of why nothing was added — deliberately NOT a
              // review item, so a version-bump re-run cannot toast about this
              // unchanged, working setup on every extension update.
              output.appendLine(`[INFO] Mode migration: model "${model.id}" has no matching bundled harness mapping; no mapping was invented.`);
            }
          }
        }
      }
      if (modelChanged) {
        next[index] = updated;
        changed++;
      }
    }

    if (changed > 0) await writeModels(next);
    // Toast only for findings this scope has not acknowledged yet. The
    // reviewed list is written BEFORE the marker so the marker stays the
    // commit signal of a fully completed run.
    const reviewedKey = `${MIGRATION_FLAG}.reviewed.${completionState.scope}`;
    const acknowledged = completionState.state.get<string[]>(reviewedKey);
    const fresh = reviewEntries.filter(entry =>
      !Array.isArray(acknowledged) || !acknowledged.includes(entry.sig));
    await completionState.state.update(reviewedKey, [...new Set(reviewEntries.map(entry => entry.sig))].sort());
    await completionState.state.update(`${MIGRATION_FLAG}.${completionState.scope}`, marker);
    // Models with at least one not-yet-shown finding — counted by index, never
    // by re-splitting a signature (ids may contain `|`); shared by BOTH toasts.
    const freshModels = new Set(fresh.map(entry => entry.index)).size;
    if (changed > 0) {
      const parameters = repaired.size > 0
        ? `Customized parameters were kept; ${repaired.size} model(s) received known preset-control repairs.`
        : 'Your parameters were kept.';
      output.appendLine(`[INFO] Mode migration: updated ${changed} model(s). ${parameters} Identity and other settings were preserved.`);
      void vscode.window.showInformationMessage(
        `vLLM-Copilot${version ? ` ${version}` : ''} updated mode identifiers and compatible harness mappings for ${changed} model(s). ${parameters} Reselect the mode once in existing chats.${freshModels ? ` ${freshModels} model(s) need manual review; see vLLM-Copilot Output.` : ''}`,
      );
    } else if (fresh.length > 0) {
      void vscode.window.showWarningMessage(
        `vLLM-Copilot: ${freshModels} model(s) need manual mode migration. Settings were kept unchanged; see vLLM-Copilot Output.`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`[WARN] Mode migration failed: ${message}`);
    void vscode.window.showErrorMessage(`vLLM-Copilot: could not migrate model modes; will retry next start. ${message}`);
  }
}
