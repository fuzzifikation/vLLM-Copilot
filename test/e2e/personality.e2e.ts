/**
 * Personality on the wire: the half of a model's personality that no unit test can
 * prove. The rule engine has its own suites (`promptReplacer`, `personalityStore`,
 * `systemMessagePipeline`), and the live gateway rail sees a reply but never its own
 * request. This scenario drives the REAL extension host with a REAL system message
 * through `sendRequest` and asserts on the bytes the loopback mock journalled: the
 * sentence the user's rule replaces is gone from the wire, the sentence the rule
 * writes is on it, and as a second test, the capture file a user is pointed at when
 * they write a rule says the same thing.
 *
 * Two host facts this file is built around, both measured on stable 1.151.0 while
 * the scenario was written, neither of them visible from a unit test:
 *
 * 1. Stable VS Code refuses a system-role message from ANY extension that does not
 *    hold the `languageModelSystem` API proposal, and the refusal comes out of
 *    `sendRequest`'s message conversion (measured 2026-12-17): a message-LIKE
 *    literal `{ role: 3, content: [...] }` is refused exactly as
 *    `new vscode.LanguageModelChatMessage(3, …)` is. The grant needs BOTH an
 *    `enabledApiProposals` entry in the shipped manifest AND a development launch;
 *    `--enable-proposed-api=<id>` on its own changes nothing (also measured). This
 *    extension ships no proposals and will not start for a test, so both scenarios
 *    below report PENDING and name the gate rather than failing the rail or quietly
 *    passing. Closing the gap is an owner call: a staged dev copy of this extension
 *    that declares the proposal, or leaving the claim to the unit suites. In
 *    production the caller is VS Code itself (Copilot, the Agent Host), which no
 *    proposal list gates - the seam is real, the test host is what cannot cross it.
 * 2. Both files this scenario touches live in the rail's workspace folder, spelled
 *    the way a user spells them: the rule file as a RELATIVE `.vllm/e2e-personality.json`
 *    (the join branch of `resolveWorkspaceRelativePath`, which is what a real
 *    setting contains) and the recording at `<workspace>/.vllm/system-messages.json`,
 *    where the product puts it and nowhere else. That is possible only because the
 *    rail's scratch workspace sits at `.vscode-test/e2e-workspace`. It used to be
 *    `temp/e2e-workspace`, and the security layer on the machine this was written
 *    on refuses every write whose path contains the substring "temp" - the fixture
 *    could not be created there, for a reason that has nothing to do with this
 *    product. The capture test still probes writability and reports pending with the
 *    reason instead of passing quietly: a folder the product may not write into is
 *    worth printing, not papering over.
 *
 * Deliberately OUT of `npm run build`, like the rest of the rail: `npm run test:e2e`.
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { chunk, finishWithUsage, startMockBackend, type MockBackend } from './mockBackend.js';

const VENDOR = 'vllm-copilot';
const MODEL_CFG_ID = 'e2e-personality';
const WIRE_ID = 'mock/e2e-model';
const RULE_NAME = 'e2e-voice';
const SYSTEM_ROLE = 3;
/** Where the persona rule file goes, spelled the way a user spells it: relative to
 *  the open folder, inside `.vllm` beside the capture file the manual points at.
 *  `resolveWorkspaceRelativePath` is `path.resolve(root, value)`, so this covers
 *  the join branch real settings take, which an absolute path would skip. */
const RULES_RELATIVE = '.vllm/e2e-personality.json';

/** The two sentences the one rule trades. Marks, not prose: a failure log that
 *  reads "E2E-VANILLA-VOICE is still on the wire" needs no decoding. */
const VANILLA_SENTENCE = 'You are E2E-VANILLA-VOICE, the assistant that ships with the editor.';
const PERSONA_SENTENCE = 'You are E2E-PERSONA-VOICE, a blunt senior engineer who answers in one sentence.';

/** One entry of `.vllm/system-messages.json`, restated rather than imported: this
 *  rail compiles against the editor API, not against `src/`. */
interface CaptureEntry {
  receivedContent: string;
  deliveredContent: string;
  rulesApplied: string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise(done => setTimeout(done, ms));
}

/** Stable VS Code refuses a system-role message from an extension that does not
 *  hold the `languageModelSystem` proposal, and the grant needs BOTH the manifest
 *  entry and a development launch. This repository ships neither on purpose, so on
 *  a faithful window the two scenarios below report themselves pending, naming the
 *  gate, rather than failing the rail or quietly passing. */
const PROPOSAL_GATE = /CANNOT use API proposal: languageModelSystem/;
const GATE_NOTE =
  '[personality e2e] PENDING: this VS Code refuses a system-role message from an extension without the ' +
  '`languageModelSystem` proposal, and this extension ships no `enabledApiProposals` entry (by design). ' +
  'The personality rules and the wire shape are covered by unit suites; the end-to-end claim stays open ' +
  'until the owner decides between a staged dev copy that declares the proposal and no proof at all.';

function workspaceRoot(): string {
  const folder = vscode.workspace.workspaceFolders?.[0];
  assert.ok(folder, 'the rail must run with a workspace folder open (see .vscode-test.mjs)');
  return folder.uri.fsPath;
}

/** Poll the vendor query until this scenario's model appears, as every file in this
 *  rail does: the first vendor query pays activation plus live discovery. */
async function resolveModel(): Promise<vscode.LanguageModelChat> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const models = await vscode.lm.selectChatModels({ vendor: VENDOR });
    const mine = models.find(m => m.id === MODEL_CFG_ID);
    if (mine) return mine;
    if (Date.now() > deadline) {
      assert.fail(`model "${MODEL_CFG_ID}" never appeared for vendor "${VENDOR}" within 90s`);
    }
    await sleep(2000);
  }
}

/** The mock backend for this file's scenario; the rail owns exactly one window,
 *  so the journal is module state, same as `mockBackend.ts` assumes. */
let backend!: MockBackend;
/** Set by the probe turn in `before` when the host refuses role 3. */
let gated = false;

/** A turn that carries the host's system prompt. Returns the reply text and the
 *  wire body the backend journalled for this turn, so each test reads only the
 *  bytes its own turn produced. */
async function turnWithSystemPrompt(model: vscode.LanguageModelChat): Promise<{ text: string; wire: { role: string; content: unknown }[] }> {
  const requestsBefore = backend.requests.length;
  backend.queue.push({ sse: chunk({ role: 'assistant', content: 'noted' }) + finishWithUsage(30, 2) });

  // Message-like on purpose: see fact 1 in the file header.
  const systemMessage = {
    role: SYSTEM_ROLE,
    content: [new vscode.LanguageModelTextPart(VANILLA_SENTENCE)],
  } as unknown as vscode.LanguageModelChatMessage;

  const cts = new vscode.CancellationTokenSource();
  const response = await model.sendRequest(
    [systemMessage, vscode.LanguageModelChatMessage.User('Reply with exactly: E2E-OK')],
    {},
    cts.token
  );
  const texts: string[] = [];
  for await (const part of response.stream) {
    if (part instanceof vscode.LanguageModelTextPart) texts.push(part.value);
  }
  cts.dispose();

  const asked = backend.requests.length - requestsBefore;
  assert.equal(asked, 1, 'exactly one HTTP request: no retry, no double-fire');
  const body = backend.requests[requestsBefore] as { messages?: unknown };
  return { text: texts.join(''), wire: (body.messages ?? []) as { role: string; content: unknown }[] };
}

/** The capture write is fire-and-forget by design (a prompt recording must never
 *  slow a turn), so the reader polls instead of claiming it is synchronous. */
async function readCaptureEntry(file: string, want: string): Promise<CaptureEntry | undefined> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(file, 'utf-8'));
      if (Array.isArray(parsed)) {
        const hit = (parsed as CaptureEntry[]).find(
          e => typeof e?.receivedContent === 'string' && e.receivedContent.includes(want)
        );
        if (hit) return hit;
      }
    } catch {
      /* not written yet */
    }
    if (Date.now() > deadline) return undefined;
    await sleep(200);
  }
}

describe('personality reaches the wire: real host, real system message, mock backend', function () {
  let rulesPath = '';
  let capturePath = '';

  this.timeout(180_000);

  before(async () => {
    backend = await startMockBackend();
    const vllmDir = path.join(workspaceRoot(), '.vllm');
    rulesPath = path.join(vllmDir, 'e2e-personality.json');
    capturePath = path.join(vllmDir, 'system-messages.json');
    await fs.mkdir(vllmDir, { recursive: true });
    await fs.writeFile(
      rulesPath,
      JSON.stringify(
        {
          meta: { name: 'E2E Voice', description: 'Rewrites one sentence and nothing else.' },
          rules: [{ ruleName: RULE_NAME, find: VANILLA_SENTENCE, replace: PERSONA_SENTENCE }],
        },
        null,
        2
      ),
      'utf-8'
    );

    const cfg = vscode.workspace.getConfiguration('vllm-copilot');
    await cfg.update(
      'servers',
      [{ id: 'e2e', serverUrl: backend.base, serverType: 'vllm', requestHeaders: {} }],
      vscode.ConfigurationTarget.Global
    );
    await cfg.update(
      'models',
      [{ id: MODEL_CFG_ID, vllmModelId: WIRE_ID, server: 'e2e', systemMessageReplacementsFile: RULES_RELATIVE }],
      vscode.ConfigurationTarget.Global
    );
    await cfg.update('systemMessageCapture', true, vscode.ConfigurationTarget.Global);

    // One probe turn asks the question that decides whether either scenario can run
    // at all here: does this host let an extension carry a system role?
    try {
      await turnWithSystemPrompt(await resolveModel());
    } catch (err) {
      if (!PROPOSAL_GATE.test(String(err))) throw err;
      gated = true;
      console.log(GATE_NOTE);
    }
  });

  after(async () => {
    await backend.close();
    const cfg = vscode.workspace.getConfiguration('vllm-copilot');
    await cfg.update('systemMessageCapture', undefined, vscode.ConfigurationTarget.Global);
    await fs.rm(rulesPath, { force: true });
  });

  it('sends the persona sentence instead of the incoming one', async function () {
    if (gated) this.skip();
    const { text, wire } = await turnWithSystemPrompt(await resolveModel());
    assert.equal(text, 'noted', 'the turn must complete normally with a personality applied');

    const system = wire.find(m => m.role === 'system');
    assert.ok(
      system,
      `no system message reached the backend; the wire carried roles [${wire.map(m => m.role).join(', ')}]. ` +
        `Either the host drops role ${SYSTEM_ROLE} before the provider sees it or the converter changed shape, ` +
        'and until this passes, personality replacement is unverified on the wire.'
    );
    const sent = String(system.content);
    assert.ok(sent.includes(PERSONA_SENTENCE), `the wire must carry the persona sentence, got: ${sent.slice(0, 300)}`);
    assert.ok(!sent.includes(VANILLA_SENTENCE), 'the sentence the rule replaces must not survive to the wire');
    assert.ok(
      wire.some(m => m.role === 'user' && String(m.content).includes('E2E-OK')),
      'the user turn must still reach the wire beside the replaced prompt'
    );
  });

  it('records the swap in the capture file the user is pointed at', async function () {
    if (gated) this.skip();
    // The recording lives in the rail's workspace folder. Where a machine refuses
    // writes there, this half reports itself as pending instead of quietly passing.
    try {
      await fs.mkdir(path.dirname(capturePath), { recursive: true });
      await fs.writeFile(path.join(path.dirname(capturePath), '.e2e-write-probe'), 'x');
      await fs.rm(path.join(path.dirname(capturePath), '.e2e-write-probe'), { force: true });
    } catch (err) {
      // Logged before the skip: `this.skip()` throws out of the test, so anything
      // written after it never runs.
      console.log(
        `[personality e2e] the workspace folder ${path.dirname(capturePath)} refuses writes ` +
          `(${(err as NodeJS.ErrnoException).code ?? err}), so the capture half is reported pending. ` +
          'The wire proof above still stands.'
      );
      this.skip();
    }

    await turnWithSystemPrompt(await resolveModel());
    const entry = await readCaptureEntry(capturePath, VANILLA_SENTENCE);
    assert.ok(entry, 'the capture file never recorded this system message');
    assert.ok(entry.deliveredContent.includes(PERSONA_SENTENCE), 'the recording must show what was sent');
    assert.deepEqual(entry.rulesApplied, [RULE_NAME], 'the recording must name the rule that fired');
  });
});
