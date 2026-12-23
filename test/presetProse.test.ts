import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Owner ruling 2026-12-20: a preset states model facts only. The extension
 * configures a client; it never serves a model and never advises anyone on how
 * to. Engine names, server flags, parser names, version floors and container
 * tags therefore have no place in a preset header or its user-visible
 * meta.notes. This guard exists because the rule was already broken in 23 of
 * 39 shipped files once and was repaired by hand.
 *
 * The same ruling puts presets under the repository prose law (TS6): no em
 * dashes in anything a human reads, meta.notes and headers included.
 */
const dir = fileURLToPath(new URL('../model-configs/', import.meta.url));
const presets = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'index.json');

const SERVING_VOCABULARY: readonly [string, RegExp][] = [
  ['engine name', /\bvllm\b|\bvLLM\b|\bVllm\b|\bSGLang\b|\bsglang\b|\bllama\.cpp\b/i],
  ['recipe or project citation', /recipes\.vllm\.ai|docs\.vllm\.ai|vllm-project\/|vllm\/vllm-openai/i],
  ['server flag', /--[a-z][a-z0-9]*(?:-[a-z0-9]+)+/],
  ['environment variable', /\bVLLM_[A-Z0-9_]+\b/],
  ['server parser', /\bparser\b|\bParser\b/],
  ['release channel or container', /\bnightly\b|\bdocker\b|\bpip install\b/i],
];

describe('shipped presets stay model facts', () => {
  it('finds the shipped preset set', () => {
    expect(presets.length).toBeGreaterThanOrEqual(39);
  });

  for (const [label, pattern] of SERVING_VOCABULARY) {
    it(`carries no ${label}`, () => {
      const offenders = presets.flatMap((file) =>
        readFileSync(`${dir}${file}`, 'utf8').split(/\r?\n/).flatMap((line, i) => {
          const m = line.match(pattern);
          return m ? [`${file}:${i + 1} [${m[0]}] ${line.trim().slice(0, 90)}`] : [];
        }),
      );
      expect(offenders, `Remove serving guidance from presets; keep the model-side fact instead:\n${offenders.join('\n')}`).toEqual([]);
    });
  }

  it('uses no em dash in any preset, meta.notes included', () => {
    const offenders = presets.flatMap((file) =>
      readFileSync(`${dir}${file}`, 'utf8').split(/\r?\n/).flatMap((line, i) => (line.includes('\u2014') ? [`${file}:${i + 1}`] : [])),
    );
    expect(offenders).toEqual([]);
  });

  it('keeps the maintainer README under the same two rules', () => {
    const readme = readFileSync(`${dir}README.md`, 'utf8');
    expect(readme).not.toMatch(/\u2014/);
    expect(readme).not.toMatch(/recipes\.vllm\.ai|docs\.vllm\.ai/);
  });
});
