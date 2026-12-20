/**
 * Loaders for the plain-ESM modules in `dsh/shared/`.
 *
 * The extension imports them by absolute path at runtime instead of by static
 * specifier. Two reasons, both about surviving on a stranger's machine: a
 * static cross-directory import would have to survive `tsc`'s output layout
 * (the compiled file lands in `out/` and the relative path would then point
 * outside the package), and there is no bundler here to rewrite it, because
 * esbuild's postinstall is blocked by this project's npm install-script policy.
 * Absolute paths off the extension root are unambiguous in both dev and the
 * packed VSIX.
 */
import { pathToFileURL } from 'node:url'
import path from 'node:path'

export interface OverlayModule {
  buildOverlay(dumpText: string, input: {
    provider?: string
    model: string
    /** Thinking levels the aimed-at model offers; see `dsh/shared/overlay.mjs`. */
    efforts?: readonly string[]
    /**
     * Mount our own editor tool child into every tool-bearing preset. The child
     * finds the VS Code window in the editor phonebook at runtime, so no
     * control URL and no bearer token ever reaches `cordis.patch.yml`.
     */
    mountEditorTools?: boolean
    /**
     * Full package name -> installed truth. Restated preset children it rejects
     * are dropped instead of echoing through every regenerate; see
     * `dropUnresolvableChildLines` in `dsh/shared/overlay.mjs`.
     */
    isInstalled?: (name: string) => boolean
    /**
     * Whether this compose owns the `agent-default-model` row. True aims the
     * harness at `model`; false leaves the row to the profile's own rows, which
     * is what the user chose in dsh's Models page (standing ruling 12).
     */
    stateDefaultModel?: boolean
    /**
     * Verbatim lines of an `agent-default-model` row a dsh write left inside our
     * own generated block, re-emitted untouched instead of aimed. Only meaningful
     * with `stateDefaultModel`; see `decideDefaultModel`.
     */
    defaultModelRow?: readonly string[]
  }): {
    yml: string
    disabled: number
    skipped: string[]
    /** Rows this release no longer composes, which the caller must say out loud. */
    drift: string[]
    presetMounts: string[]
    /** Preset children dropped as unresolvable, with the preset row that carried them. */
    staleChildren: Array<{ row: string; id: string; name: string }>
    provider: string
    model: string
    effort?: string
    effortDropped?: string
  }
  stripManagedChildLines(cfgLines: string[]): string[]
  dropUnresolvableChildLines(cfgLines: string[], isInstalled: (name: string) => boolean): { lines: string[]; dropped: Array<{ id: string; name: string }> }
  mergePatchLayer(existing: string, overlayYml: string): string
  /** A top-level row's config lines as the profile's own rows state them (fence excluded). */
  patchUserRowConfig(patchText: string, rowId: string): string[]
  /** The route the profile's own rows aim the default model at, or null. */
  patchStatesDefaultModel(patchText: string): { provider: string; model: string } | null
  /**
   * Whose turn it is to state the default model, asked of the whole file: dsh
   * persists a config into the layer that DECLARES the row, so after a bootstrap
   * aim its writes land inside our generated block. `echo` hands those bytes back
   * untouched. See `decideDefaultModel` in `dsh/shared/overlay.mjs`.
   */
  decideDefaultModel(
    patchText: string,
    homeText: string,
    opts: { provider: string; model: string; modelIds: readonly string[] },
  ): { action: 'aim' } | { action: 'leave' } | { action: 'echo'; lines: string[] }
  PATCH_LAYER_START: string
  PATCH_LAYER_END: string
  PRIVACY_ROWS: readonly string[]
  DEPENDENT_ROWS: readonly string[]
}

export interface StagingModule {
  stageCore(input: {
    coreDir: string
    sourceManifest: Record<string, unknown> & { version?: string; dependencies?: Record<string, string> }
    targetDir: string
    docsDir?: string
    coreVersion?: string
    description?: string
  }): { name: string; version: string; dependencies?: Record<string, string> }
  stageAdapter(input: { pluginDir: string; targetDir: string }): { name: string; version: string }
  readCoreStamp(file: string): { coreVersion?: string; extensionVersion?: string; pluginFingerprint?: string; stagedAt?: string } | undefined
  writeCoreStamp(file: string, stamp: Record<string, unknown>): Record<string, unknown>
}

export interface PluginSnapshotModule {
  SNAPSHOT_VERSION: number
  parseSnapshot(text: string, label?: string): unknown
}

async function loadShared<T>(extensionRoot: string, file: string): Promise<T> {
  const target = pathToFileURL(path.join(extensionRoot, 'dsh', 'shared', file)).href
  try {
    return (await import(target)) as T
  } catch (err) {
    throw new Error(
      `vLLM-Copilot cannot load its own ${file} from ${path.join(extensionRoot, 'dsh', 'shared')}. ` +
        `That folder is missing from the installed extension, so the package is incomplete: ${(err as Error).message}`,
    )
  }
}

export const loadOverlay = (extensionRoot: string): Promise<OverlayModule> => loadShared<OverlayModule>(extensionRoot, 'overlay.mjs')
export const loadStaging = (extensionRoot: string): Promise<StagingModule> => loadShared<StagingModule>(extensionRoot, 'core-staging.mjs')

/**
 * The staged plugin is the authority on the snapshot contract, so the writer
 * validates its own output through the loader the harness will actually run.
 */
export async function loadPluginSnapshotModule(pluginStageDir: string): Promise<PluginSnapshotModule> {
  const target = pathToFileURL(path.join(pluginStageDir, 'snapshot.js')).href
  const mod = (await import(target)) as Partial<PluginSnapshotModule>
  if (typeof mod.SNAPSHOT_VERSION !== 'number' || typeof mod.parseSnapshot !== 'function') {
    throw new Error(`staged adapter at ${pluginStageDir} does not export SNAPSHOT_VERSION/parseSnapshot`)
  }
  return mod as PluginSnapshotModule
}
