import { describe, it, expect } from 'vitest';
import { createEditorTools } from '../src/vscode/harness/editor-tools.js';

/**
 * The harness registers each editor tool as `mcp__vllmc_editor__<name>`.
 * An agent session keeps the tool list it was handed when it started: after a
 * harness update an already-open session can still hold the old names while
 * the registry behind it is new. Renaming or removing a tool turns that stale
 * list into calls to a name nothing answers, which surfaces to the user as
 * `Error: unknown tool "<name>"` (observed 2026-12-20 on `run_terminal`, after
 * its short name was qualified in v1.40.2).
 *
 * Names are therefore additive. Adding a tool is safe: a stale session simply
 * never calls it. Renaming or removing one is a breaking change for every
 * open session and needs a deliberate edit here plus a release note.
 *
 * This lives in the .js lane on purpose: importing editor-tools.ts into a
 * typed test would type-check it against the deliberately thin vscode mock.
 */
const PINNED_TOOL_NAMES = [
  'editor_state',
  'editor_diagnostics',
  'editor_open_file',
  'editor_open_diff',
  'editor_notify',
  'editor_ask',
  'run_terminal',
];

describe('editor tool names are additive', () => {
  it('pins the exact set the harness registers under mcp__vllmc_editor__', () => {
    const tools = createEditorTools({ disposables: [] }).tools();
    expect(tools.map((t) => t.name)).toEqual(PINNED_TOOL_NAMES);
  });

  it('keeps every name a bare identifier so the qualified wire name stays predictable', () => {
    for (const name of PINNED_TOOL_NAMES) expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
  });
});
