/**
 * Redact a browser-originated diagnostic before it reaches the DeepSeek Harness
 * output channel. Same-origin page code is untrusted input: keep only a kind,
 * an error name, one bounded message and a bounded stack. Never accept arbitrary
 * console payloads or DOM dumps.
 */

const MAX_NAME = 80
const MAX_MESSAGE = 600
const MAX_STACK = 1800
const MAX_TOTAL = 2800
const KINDS = new Set(['error', 'unhandledrejection', 'console.error', 'client-sync', 'client-log-suppressed'])

function oneLine(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const normalized = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (normalized.length <= max) return normalized
  return `${normalized.slice(0, max - 3).trimEnd()}...`
}

/** Remove credentials, opaque tokens, URLs and filesystem paths from diagnostic text. */
export function redactClientText(value: string): string {
  let text = value
  // Absolute URLs carry private hosts, paths, query tokens and fragments. Keep
  // the surrounding prose and punctuation, never the address itself.
  text = text.replace(/\b(?:https?|wss?|ftp|file|data|blob|vscode(?:-webview|-resource)?|dsh-resource):[^\s"'<>]+/gi, (whole) => {
    // Keep only source coordinates and closing punctuation from a stack URL.
    const tail = /(?::\d+:\d+)?[)\]},.;:]*$/.exec(whole)?.[0] ?? ''
    return `[url]${tail}`
  })
  // Scheme-less IPv4 and localhost addresses, plus the path behind them. The URL
  // rule above is keyed on a scheme, so `127.0.0.1:59580/sessions/sess_…` reached
  // the log untouched, and the path there names a session.
  text = text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#][^\s"'<>)\]]*)?/g, '[address]')
  text = text.replace(/\blocalhost(?::\d+)?(?:[/?#][^\s"'<>)\]]*)?/gi, '[address]')
  // Credentials in URL user-info (including URLs whose scheme was not listed).
  text = text.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[redacted]@')
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [redacted]')
  text = text.replace(
    /\b(authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|passwd|cookie|set-cookie)\b(\s*[:=]\s*)(?:"[^"]*"?|'[^']*'?|[^\s,;]+)/gi,
    (_whole, key: string, separator: string) => `${key}${separator}[redacted]`,
  )
  // Known credential shapes, then a conservative high-entropy catch-all for
  // unprefixed keys. Hyphenated/slashed package names are deliberately not
  // matched by the catch-all.
  text = text.replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|tvly-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|AIza[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[redacted]')
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g, '[redacted]')
  // The digit test belongs INSIDE the token. Written as a lookahead over the rest
  // of the line, it redacted a 32-character key only when some unrelated digit
  // happened to appear later in the same field, so the identical secret either
  // vanished or reached the log depending on the prose after it.
  text = text.replace(/\b(?=[A-Za-z0-9_+=-]{32,}\b)(?=[A-Za-z0-9_+=-]*[0-9])[A-Za-z0-9_+=-]+\b/g, '[redacted]')
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]')
  // Filesystem paths can identify projects or users even without a URL scheme.
  text = text.replace(/\b[A-Za-z]:\\(?:[^\s\\"'<>]+\\)*[^\s\\"'<>]*/g, '[path]')
  text = text.replace(/\b(?:\\\\[^\s\\]+\\[^\s"'<>]*)/g, '[path]')
  text = text.replace(/(?<![A-Za-z0-9])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+(?::\d+(?::\d+)?)?/g, '[path]')
  return text
}

/** Turn one validated browser report into a single bounded, redacted log line. */
export function formatClientLogReport(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const report = value as Record<string, unknown>
  const rawKind = typeof report.kind === 'string' ? report.kind : ''
  if (!KINDS.has(rawKind)) return undefined
  const kind = rawKind
  const name = oneLine(redactClientText(oneLine(report.name, MAX_NAME)), MAX_NAME)
  const message = oneLine(redactClientText(oneLine(report.message, MAX_MESSAGE + 200)), MAX_MESSAGE)
  const stack = oneLine(redactClientText(oneLine(report.stack, MAX_STACK + 400)), MAX_STACK)
  if (!message && !name && !stack) return undefined
  const headline = `${name && name !== 'Error' ? `${name}: ` : ''}${message}`
  const line = `harness client ${kind}: ${headline}${stack ? ` | ${stack}` : ''}`
  return line.length <= MAX_TOTAL ? line : `${line.slice(0, MAX_TOTAL - 3).trimEnd()}...`
}
