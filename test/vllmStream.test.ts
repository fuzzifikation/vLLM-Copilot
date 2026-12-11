import { describe, it, expect, afterEach, vi } from 'vitest';
import { VllmClient } from '../src/vscode/copilot/vllmClient.js';

function makeOutput(): any { return { appendLine: () => {} }; }

/** Build a Response with an SSE body composed of the given lines (one per `data:` line). */
function sseResponse(lines: string[]): Response {
  const body = lines.map(l => `data: ${l}\n`).join('') + '\n';
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Same as above but emits each line in a separate chunk to exercise the line buffer. */
function sseResponseChunked(lines: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const l of lines) {
        controller.enqueue(new TextEncoder().encode(`data: ${l}\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** Emit raw chunks verbatim: arbitrary byte splits, NOT aligned to lines or events. */
function sseResponseRawChunks(chunks: string[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(new TextEncoder().encode(c));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('VllmClient.chatCompletionStream', () => {
  // No config stub by design: chatCompletionStream passes the caller's
  // serverConfig straight into ChatTransport.stream — nothing on this path
  // reads settings (the deleted stubConfig mocked a pre-registry shape for
  // a reader that does not exist, CR-102).
  afterEach(() => vi.restoreAllMocks());

  it('yields text content from a basic streamed response', async () => {
    const lines = [
      JSON.stringify({ choices: [{ delta: { content: 'Hello' }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ delta: { content: ' world' }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(lines));

    const client = new VllmClient(makeOutput());
    const events: any[] = [];
    for await (const e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
      events.push(e);
    }

    const text = events.map(e => e.content).join('');
    expect(text).toBe('Hello world');
    expect(events.some(e => e.finishReason === 'stop')).toBe(true);
  });

  it('accumulates tool call arguments across multiple chunks', async () => {
    const lines = [
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'readFile', arguments: '' } }] }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"/foo"}' } }] }, finish_reason: null }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
      '[DONE]',
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(lines));

    const client = new VllmClient(makeOutput());
    const events: any[] = [];
    for await (const e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
      events.push(e);
    }

    const finished = events.flatMap(e => e.finishedToolCalls);
    expect(finished).toHaveLength(1);
    expect(finished[0].name).toBe('readFile');
    expect(finished[0].arguments).toBe('{"path":"/foo"}');
  });

  it('survives chunk boundaries that split lines (line buffer)', async () => {
    // Emit lines in separate fetch chunks to ensure the internal newline buffer works.
    const lines = [
      JSON.stringify({ choices: [{ delta: { content: 'A' } }] }),
      JSON.stringify({ choices: [{ delta: { content: 'B' } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponseChunked(lines));

    const client = new VllmClient(makeOutput());
    let text = '';
    for await (const e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
      text += e.content;
    }
    expect(text).toBe('AB');
  });

  it('keeps a chunk whose first bytes are literal "data:" inside a JSON string intact', async () => {
    // The bug: normalizeSSE() anchored `^data:` at index 0 of EVERY raw chunk,
    // so a network boundary landing inside a JSON payload right before literal
    // `data:` in the model's own TEXT injected a newline mid-JSON. The parser
    // then dispatched the truncated line as its own (unparseable) event and the
    // token vanished. Chunk 1 therefore ends mid-JSON WITHOUT a newline and
    // chunk 2 begins with the literal `data:` — it is NOT at a line start.
    const content = 'data: the payload';
    const first = JSON.stringify({ choices: [{ delta: { content: 'header ' }, finish_reason: null }] });
    const second = JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] });
    const stop = JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] });
    const split = second.indexOf('"data:'); // inside the JSON string value
    expect(split).toBeGreaterThan(0);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponseRawChunks([
      `data: ${first}\ndata: ${second.slice(0, split + 1)}`, // ends mid-string, no newline
      `${second.slice(split + 1)}\ndata: ${stop}\ndata: [DONE]\n\n`, // begins with data:
    ]));

    const client = new VllmClient(makeOutput());
    let text = '';
    for await (const e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
      text += e.content;
    }
    expect(text).toBe('header ' + content);
  });

  it('processes a final line that lacks a trailing newline (buffer flush)', async () => {
    // Stream ends right after a complete data line with no trailing "\n" and no [DONE].
    const body =
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi' }, finish_reason: null }] })}\n` +
      `data: ${JSON.stringify({ choices: [{ delta: { content: '!' }, finish_reason: 'stop' }] })}`;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    });
    const response = new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    const client = new VllmClient(makeOutput());
    let text = '';
    let finish: string | undefined;
    for await (const e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
      text += e.content;
      if (e.finishReason) finish = e.finishReason;
    }
    expect(text).toBe('Hi!');
    expect(finish).toBe('stop');
  });

  it('emits a final usage event when the server sends usage as the last chunk', async () => {
    const lines = [
      JSON.stringify({ choices: [{ delta: { content: 'hi' } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 } }),
      '[DONE]',
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(lines));

    const client = new VllmClient(makeOutput());
    const usages: any[] = [];
    for await (const e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
      if (e.usage) usages.push(e.usage);
    }
    expect(usages).toHaveLength(1);
    expect(usages[0]).toEqual({ prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 });
  });

  it('skips malformed SSE lines without aborting the stream', async () => {
    const lines = [
      'not json',
      JSON.stringify({ choices: [{ delta: { content: 'ok' } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(lines));

    const client = new VllmClient(makeOutput());
    let text = '';
    for await (const e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
      text += e.content;
    }
    expect(text).toBe('ok');
  });

  it('throws when the server sends an error chunk mid-stream', async () => {
    const lines = [
      JSON.stringify({ choices: [{ delta: { content: 'partial' } }] }),
      JSON.stringify({ error: { message: 'context length exceeded' } }),
    ];
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse(lines));

    const client = new VllmClient(makeOutput());
    const run = async () => {
      for await (const _e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
        // drain
      }
    };
    await expect(run()).rejects.toThrow(/context length exceeded/);
  });

  it('surfaces ERR_STREAM_PREMATURE_CLOSE as a targeted message (not a generic stream error)', async () => {
    // Simulate a reverse proxy / network drop mid-stream: the ReadableStream
    // errors with code ERR_STREAM_PREMATURE_CLOSE after emitting one chunk.
    // The user should see "prematurely" in the message so formatError maps it
    // to the actionable explanation. This verifies streamReader's detection
    // (code OR message match) and that we don't wrap it into a generic dump.
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n`));
        // Emulate undici's ERR_STREAM_PREMATURE_CLOSE rejection from reader.read()
        queueMicrotask(() => controller.error(Object.assign(new Error('Premature close'), { code: 'ERR_STREAM_PREMATURE_CLOSE' })));
      },
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );

    const client = new VllmClient(makeOutput());
    let caught: unknown;
    try {
      for await (const _e of client.chatCompletionStream('m', [], {}, new AbortController().signal)) {
        // drain
      }
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(String((caught as Error).message)).toMatch(/prematurely/i);
  });
});

