/**
 * Turning an installer's byte stream into lines a human is watching.
 *
 * The slow part of a harness install is somebody else's installer: npm for the
 * runtime tree, pnpm for the profile. Both are invoked as child processes with
 * piped stdio, which means (a) nothing arrives until a chunk arrives, (b) npm
 * repaints one line with `\r` when it thinks a terminal is listening and says
 * almost nothing when it is not, and (c) a chunk boundary falls wherever the
 * pipe likes, never where a sentence does. This is the one place that knows how
 * to cut that stream into complete lines, so no caller has to re-derive it and
 * no half-word ever reaches the output panel.
 *
 * Nothing here decides what is worth showing — that is the caller's log level.
 */

export interface InstallerLineSink {
  /** Feed one chunk of raw stdout/stderr. Complete lines are emitted as they form. */
  push(chunk: string): void
  /** Emit whatever the last chunk left unterminated. Call once, after the child closes. */
  flush(): void
}

/**
 * Split a piped installer's output into lines on `\r` OR `\n` (either ends a
 * line: `\r` is npm's repaint, `\n` is everything else), trimming blank noise,
 * and hold back a trailing partial until the rest of it arrives.
 */
export function installerLines(onLine: (line: string) => void): InstallerLineSink {
  let carry = ''
  const emit = (raw: string): void => {
    const line = redactCredentials(raw).trim()
    if (line) onLine(line)
  }
  return {
    push(chunk: string): void {
      const parts = `${carry}${chunk}`.split(/[\r\n]+/)
      carry = parts.pop() ?? ''
      for (const part of parts) emit(part)
    },
    flush(): void {
      const rest = carry
      carry = ''
      if (rest) emit(rest)
    },
  }
}

/**
 * `https://user:pass@registry.internal/…` → `https://***@registry.internal/…`.
 *
 * npm's http-level log prints the registry URL of every fetch, and a `.npmrc`
 * may name its registry with credentials embedded in exactly that URL. Output
 * channels are copy-paste artifacts that end up in bug reports, so the secret
 * never goes in, even though npm would have sent it as a header anyway.
 */
function redactCredentials(line: string): string {
  return line.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1***@')
}
