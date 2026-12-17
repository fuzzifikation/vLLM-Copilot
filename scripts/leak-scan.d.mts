/**
 * Sidecar declaration for scripts/leak-scan.mjs, imported by test/leakScan.test.ts
 * so the tripwires assert on the rules the rail actually runs, not on a copy.
 * See that script's header for why it exists beside the scan VSCE already runs.
 */
export interface LeakFinding {
  /** credential | host | home-path | address are blocking; the rest are reported. */
  kind: 'credential' | 'host' | 'home-path' | 'address' | 'rfc1918' | 'email' | 'example-credential' | 'bare-host-in-code';
  source: string;
  lineNo: number;
  detail: string;
  line: string;
}

export interface ScanOptions {
  lineOffset?: number;
  /** Markdown, where a dotted word is a hostname; elsewhere it is usually a member access. */
  prose?: boolean;
}

export function scanText(source: string, text: string, options?: ScanOptions): LeakFinding[];
export interface ScanResult { findings: LeakFinding[]; files: number }
/** Every text file git tracks, scanned with `prose` on for markdown. */
export function scanTracked(): ScanResult;
export function trackedFiles(): string[];
/** The kinds that stop a build. Everything else is a report a human reads. */
export const BLOCKING_KINDS: readonly string[];
export const SECRET_RULES: ReadonlyArray<readonly [string, RegExp]>;
export const ALLOWED_HOSTS: ReadonlySet<string>;
