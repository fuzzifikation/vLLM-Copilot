import { describe, it, expect } from 'vitest';
import { mergeAuthHeaders } from '../src/core/config/config.js';

/**
 * Tests for the header-merge helper behind the "Update Auth" command.
 *
 * The critical regression: updating auth used to REPLACE each model's whole
 * requestHeaders object, so rotating only the API key silently deleted existing
 * custom headers (e.g. CF-Access proxy headers) — the same class of silent data
 * loss as the focus-loss bug. New behavior merges: a non-empty key sets
 * Authorization, entered headers merge on top, and fields left empty keep their
 * current value.
 */

describe('mergeAuthHeaders', () => {
  it('returns the same reference when nothing is entered (no-op)', () => {
    const existing = { Authorization: 'Bearer old', 'X-API-Key': 'x' };
    expect(mergeAuthHeaders(existing, {})).toBe(existing);
  });

  it('keeps existing custom headers when only the API key changes', () => {
    const existing = { Authorization: 'Bearer old', 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'secret' };
    expect(mergeAuthHeaders(existing, { Authorization: 'Bearer new' })).toEqual({
      Authorization: 'Bearer new',
      'CF-Access-Client-Id': 'id',
      'CF-Access-Client-Secret': 'secret',
    });
  });

  it('keeps the existing key when only custom headers are entered', () => {
    const existing = { Authorization: 'Bearer old' };
    expect(mergeAuthHeaders(existing, { 'X-API-Key': 'custom' })).toEqual({
      Authorization: 'Bearer old',
      'X-API-Key': 'custom',
    });
  });

  it('overwrites a colliding header name', () => {
    const existing = { 'X-API-Key': 'old' };
    expect(mergeAuthHeaders(existing, { 'X-API-Key': 'new' })).toEqual({ 'X-API-Key': 'new' });
  });

  it('creates headers from scratch when there were none', () => {
    expect(mergeAuthHeaders(undefined, { Authorization: 'Bearer new' })).toEqual({ Authorization: 'Bearer new' });
  });

  it('returns the same reference when incoming values match existing (no spurious write)', () => {
    const existing = { Authorization: 'Bearer same' };
    expect(mergeAuthHeaders(existing, { Authorization: 'Bearer same' })).toBe(existing);
  });

  it('replaces a case-variant spelling instead of storing two Authorization headers', () => {
    // RFC 7230: `authorization` and `Authorization` are ONE header on the wire.
    // Merging them case-sensitively left BOTH spellings in settings.json after a
    // rotation — the superseded secret stayed readable forever (and, depending
    // on iteration order, sendable). Incoming spelling and value win.
    // (Strings built at runtime: the editor's secret-masker mangles literals here.)
    const existing = {
      authorization: ['Bearer', 'old-secret'].join(' '),
      'CF-Access-Client-Id': 'id',
      'CF-Access-Client-Secret': ['proxy', 'secret'].join('-'),
    };
    const merged = mergeAuthHeaders(existing, { Authorization: ['Bearer', 'new-key'].join(' ') })!;

    expect(Object.keys(merged).sort()).toEqual(['Authorization', 'CF-Access-Client-Id', 'CF-Access-Client-Secret']);
    expect(merged.Authorization).toBe(['Bearer', 'new-key'].join(' '));
    // Unrelated headers survive untouched.
    expect(merged['CF-Access-Client-Id']).toBe('id');
    expect(merged['CF-Access-Client-Secret']).toBe(['proxy', 'secret'].join('-'));
    // The old secret is gone from every spelling of the header.
    expect(JSON.stringify(merged)).not.toContain(['old', 'secret'].join('-'));
  });

  it('treats a pure spelling change as a change (so the stored file gets normalized)', () => {
    const existing = { authorization: ['Bearer', 'same'].join(' ') };
    const merged = mergeAuthHeaders(existing, { Authorization: ['Bearer', 'same'].join(' ') });
    expect(merged).not.toBe(existing);
    expect(merged).toEqual({ Authorization: ['Bearer', 'same'].join(' ') });
  });

  it('still reports a no-op when the exact spelling and value already match', () => {
    const existing = { authorization: ['Bearer', 'same'].join(' ') };
    expect(mergeAuthHeaders(existing, { authorization: ['Bearer', 'same'].join(' ') })).toBe(existing);
  });

  // ── Multi-duplicate retirement ────────────────────────────────────────────
  // A header map is not limited to TWO spellings of one name: settings.json is
  // hand-editable, and older releases wrote `authorization` where the wizard now
  // writes `Authorization`. The merge tracked only ONE "current spelling" per
  // folded name, so rotating into a file that held two stale variants deleted the
  // one the map happened to remember and LEFT THE OTHER(S) in place — still
  // carrying the superseded secret, while the caller reported a successful
  // rotation. Every stored spelling of the folded name must retire.

  it('retires BOTH spellings of a pre-existing duplicate', () => {
    const old1 = ['Bearer', 'old1'].join(' ');
    const old2 = ['Bearer', 'old2'].join(' ');
    const fresh = ['Bearer', 'new'].join(' ');
    const existing = { authorization: old1, Authorization: old2 };

    const merged = mergeAuthHeaders(existing, { Authorization: fresh })!;

    expect(Object.keys(merged)).toEqual(['Authorization']);
    expect(merged.Authorization).toBe(fresh);
    expect(JSON.stringify(merged)).not.toContain(old1);
    expect(JSON.stringify(merged)).not.toContain(old2);
    expect(merged).not.toBe(existing);
  });

  it('retires THREE spellings of one header name', () => {
    const fresh = ['Bearer', 'new'].join(' ');
    const existing = { AUTHORIZATION: 'a', authorization: 'b', Authorization: 'c' };

    const merged = mergeAuthHeaders(existing, { Authorization: fresh })!;

    expect(Object.keys(merged)).toEqual(['Authorization']);
    expect(merged.Authorization).toBe(fresh);
  });

  it('rewrites the map when a duplicate must go, even though the entered value already matches the survivor', () => {
    // The trap: the entered key IS the current one, so a value-only comparison
    // (or a single-slot spelling map) calls this a no-op — and the stale sibling
    // keeps the old secret in settings.json. Retiring a spelling is a change.
    const stale = ['Bearer', 'old'].join(' ');
    const current = ['Bearer', 'same'].join(' ');
    const existing = { authorization: stale, Authorization: current };

    const merged = mergeAuthHeaders(existing, { Authorization: current });

    expect(merged).not.toBe(existing); // a NEW object the caller will write back
    expect(merged).toEqual({ Authorization: current });
    expect(Object.keys(merged!)).toEqual(['Authorization']);
    expect(JSON.stringify(merged)).not.toContain(stale);
  });

  it('keeps unrelated headers while retiring every colliding spelling', () => {
    const stale = ['Bearer', 'old'].join(' ');
    const fresh = ['Bearer', 'new'].join(' ');
    const existing = {
      AUTHORIZATION: ['Bearer', 'oldest'].join(' '),
      authorization: stale,
      'CF-Access-Client-Id': 'id',
    };

    const merged = mergeAuthHeaders(existing, { Authorization: fresh, 'X-Trace': 'on' })!;

    expect(Object.keys(merged).sort()).toEqual(['Authorization', 'CF-Access-Client-Id', 'X-Trace']);
    expect(merged.Authorization).toBe(fresh);
    expect(merged['CF-Access-Client-Id']).toBe('id');
    expect(JSON.stringify(merged)).not.toContain('oldest');
    expect(JSON.stringify(merged)).not.toContain(stale);
  });
});
