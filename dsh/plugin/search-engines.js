/**
 * Search backends for the bridge's `web_search` provider: request building,
 * response normalisation and the engine cascade. Pure or injected throughout -
 * every byte of network goes through the `fetchImpl` argument and every setting
 * through the `env` argument - so the whole file is testable without a network,
 * without VS Code and without a dsh process.
 *
 * No `@deepseek-ai/*` import, deliberately: the staged plugin resolves only its
 * own files plus `vllm-copilot-core`, and the dsh packages live in a different
 * tree (the runtime), so an import of one here would throw inside the profile.
 * The provider is registered against `ctx.web` by duck-typed shape, which is the
 * documented contract of the seam.
 *
 * Privacy rule - the reason this file exists at all: each attempt contacts one
 * engine, and a failed, refused, challenged, unparseable or empty attempt can
 * send the same query to the next configured engine. This module does not log
 * the query, write it to the usage outbox, or send it to a DeepSeek endpoint.
 * Failure reports name the engine and reason. The one exception to "not logged"
 * is the final DuckDuckGo challenge error, which includes a results URL with
 * the query because the caller needs it to hand the page to a human.
 */

/** Stable provider id: this is what `web_search` names in its tool description. */
export const PROVIDER_ID = 'vllmc'

/** Kept below the tool's own budget (dsh-base gives web_search 60s) per engine. */
export const DEFAULT_TIMEOUT_MS = 20000

export const DUCKDUCKGO_ENDPOINT = 'https://html.duckduckgo.com/html/'
export const BING_ENDPOINT = 'https://www.bing.com/search'
export const BRAVE_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search'
export const TAVILY_ENDPOINT = 'https://api.tavily.com/search'

/**
 * html.duckduckgo.com serves its bot check to anything that identifies itself as
 * a library (certified from this machine: a browser User-Agent yields the result
 * page, a default `node` UA yields the interstitial). One UA for every engine
 * keeps that behaviour in one place instead of four call sites.
 */
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** Every engine, in the order a search tries them when `VLLMC_SEARCH_ENGINE`
 *  names none: self-hosted, then keyed, then keyless. A named list replaces
 *  this order entirely - see `readSettings`. */
const ENGINE_ORDER = ['searxng', 'brave', 'tavily', 'duckduckgo', 'bing']

/**
 * The keyless floor, in order: DuckDuckGo first, Bing as the fallback.
 *
 * Owner ruling 2026-12-10, from live measurement rather than theory: DuckDuckGo's
 * keyless endpoint is the right default, but it serves an image challenge to a
 * machine it dislikes (HTTP 202, sticky per IP), and a tool that only works when a
 * third party is in a good mood is not a default. Bing answers the same keyless
 * request with a schema that has not moved in twenty-five years.
 *
 * The catch, in its own words: Bing's feed carries a copyright notice restricting
 * that XML to "private and non-commercial" use inside an RSS aggregator. The owner
 * accepted that reading for the fallback position; `VLLMC_SEARCH_ENGINE=duckduckgo`
 * opts out and puts DuckDuckGo alone back on the wire, and `apply` logs the notice
 * on every boot so the fact stays visible rather than buried in a config file.
 */
const KEYLESS_NOTICES = {
  bing: 'Bing licenses its RSS output for private, non-commercial use in an RSS aggregator; it is the keyless fallback in this build (VLLMC_SEARCH_ENGINE=duckduckgo to run without it)',
}

/** Read one non-empty setting out of an environment-shaped object. */
function pick(env, names) {
  for (const name of names) {
    const value = env[name]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

/**
 * Resolve which engines this process may use, in the order a search tries them.
 *
 * Keys are read from the environment only. The harness credentials service is
 * not consulted because the staged plugin must not depend on a dsh service being
 * present; a future bridge that writes keys into the launch environment needs no
 * change here.
 *
 * @param env - an environment-shaped object (`process.env` in production).
 * @returns `engines` the cascade may try (never includes an unconfigured engine)
 *   and `rejected` for each request that a setting named but could not be honoured.
 */
export function readSettings(env = {}) {
  const rejected = []
  // One knob, list semantics: name the engines to allow, IN THE ORDER you want
  // them considered (repeats ignored). Empty means "everything configured, in
  // ENGINE_ORDER".
  const named = [
    ...new Set(
      (pick(env, ['VLLMC_SEARCH_ENGINE']) ?? '')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter((entry) => entry !== ''),
    ),
  ]
  const searxngUrl = pick(env, ['VLLMC_SEARCH_SEARXNG_URL'])
  const braveKey = pick(env, ['VLLMC_SEARCH_BRAVE_API_KEY', 'BRAVE_API_KEY'])
  const tavilyKey = pick(env, ['VLLMC_SEARCH_TAVILY_API_KEY', 'TAVILY_API_KEY'])

  let timeoutMs = DEFAULT_TIMEOUT_MS
  const stated = pick(env, ['VLLMC_SEARCH_TIMEOUT_MS'])
  if (stated !== undefined) {
    const parsed = Number(stated)
    if (Number.isFinite(parsed) && parsed >= 1000 && parsed <= 120000) timeoutMs = Math.floor(parsed)
    else rejected.push({ engine: 'config', reason: 'VLLMC_SEARCH_TIMEOUT_MS is not a duration between 1000 and 120000' })
  }

  const configured = []
  if (searxngUrl !== undefined) {
    // A SearXNG base URL is the only engine whose destination the user supplies,
    // so it gets the same http(s) discipline the fetch seam applies to a URL.
    if (/^https?:\/\//i.test(searxngUrl)) configured.push({ engine: 'searxng', baseUrl: searxngUrl.replace(/\/+$/, '') })
    else rejected.push({ engine: 'searxng', reason: 'VLLMC_SEARCH_SEARXNG_URL is not an http(s) URL' })
  }
  if (braveKey !== undefined) configured.push({ engine: 'brave', apiKey: braveKey })
  if (tavilyKey !== undefined) configured.push({ engine: 'tavily', apiKey: tavilyKey })
  // The keyless floor: DuckDuckGo, with Bing behind it for the days DDG decides
  // we are a bot. Naming engines in VLLMC_SEARCH_ENGINE narrows this down and
  // puts them in the order the user wrote.
  configured.push({ engine: 'duckduckgo' }, { engine: 'bing' })

  let engines = configured
  if (named.length > 0) {
    for (const name of named.filter((entry) => !ENGINE_ORDER.includes(entry))) {
      rejected.push({ engine: name, reason: 'VLLMC_SEARCH_ENGINE names an engine that does not exist' })
    }
    // The user's order, not ENGINE_ORDER's: walking `named` is what makes
    // `bing,duckduckgo` mean Bing first. Filtering `configured` would keep the
    // built-in precedence and quietly ignore the half of the setting that says
    // in what order.
    engines = named.flatMap((name) => configured.filter((entry) => entry.engine === name))
    if (engines.length === 0) {
      rejected.push({ engine: named.join(','), reason: 'VLLMC_SEARCH_ENGINE names no engine that is configured' })
      engines = configured // the keyless floor beats a tool that can never answer
    }
  }
  const notices = engines.map((entry) => KEYLESS_NOTICES[entry.engine]).filter((notice) => notice !== undefined)
  return { engines, timeoutMs, rejected, notices }
}

/**
 * Build the one HTTP request one engine needs. Kept separate from the fetch so a
 * test can assert the wire shape - especially that no credential is attached to
 * the keyless engine, and none to a keyed engine that is not selected.
 */
export function buildRequest(target, { query, maxResults }) {
  // DSH's web tool owns the result count (`searchMaxResults`, default 10) and passes
  // it as `maxResults`. Forward what it asked for; inventing a provider default or
  // a second ceiling here would shadow the seam's configured parameter.
  const limit = Number.isFinite(maxResults) && maxResults > 0 ? Math.floor(maxResults) : undefined
  if (target.engine === 'searxng') {
    const url = new URL(`${target.baseUrl}/search`)
    url.searchParams.set('q', query)
    url.searchParams.set('format', 'json')
    return { url: url.toString(), method: 'GET', headers: { Accept: 'application/json', 'User-Agent': BROWSER_USER_AGENT } }
  }
  if (target.engine === 'brave') {
    const url = new URL(BRAVE_ENDPOINT)
    url.searchParams.set('q', query)
    if (limit !== undefined) url.searchParams.set('count', String(limit))
    return {
      url: url.toString(),
      method: 'GET',
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_USER_AGENT, 'X-Subscription-Token': target.apiKey },
    }
  }
  if (target.engine === 'tavily') {
    return {
      url: TAVILY_ENDPOINT,
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': BROWSER_USER_AGENT,
        Authorization: `Bearer ${target.apiKey}`,
      },
      body: JSON.stringify({ query, ...(limit === undefined ? {} : { max_results: limit }), include_answer: true }),
    }
  }
  if (target.engine === 'bing') {
    // Bing's RSS output, not its HTML results page: `<item><title><link>
    // <description><pubDate>` is a schema that has not moved in twenty-five years,
    // it carries the third-party URL directly (no `/ck/a` redirect to unwrap), and
    // it costs 5 KB instead of a 130 KB page of scripts. `setlang` keeps the
    // snippets in one language regardless of where the machine resolves.
    const url = new URL(BING_ENDPOINT)
    url.searchParams.set('q', query)
    url.searchParams.set('format', 'rss')
    if (limit !== undefined) url.searchParams.set('count', String(limit))
    url.searchParams.set('setlang', 'en')
    return {
      url: url.toString(),
      method: 'GET',
      expectStatus: 200,
      headers: { Accept: 'application/rss+xml,application/xml,text/xml', 'Accept-Language': 'en', 'User-Agent': BROWSER_USER_AGENT },
    }
  }
  // DuckDuckGo's own html form: POST with the query in the body, so the query
  // text stays out of the URL and out of any URL-bearing log line.
  return {
    url: DUCKDUCKGO_ENDPOINT,
    method: 'POST',
    // DuckDuckGo answers its challenge page with HTTP 202, which `response.ok`
    // calls a success: the engine's own contract is the exact status 200.
    expectStatus: 200,
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Accept-Language': 'en',
      'User-Agent': BROWSER_USER_AGENT,
    },
    body: `q=${encodeURIComponent(query)}`,
  }
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** Minimal entity decoder: the plugin has no DOM, and `&amp;` inside an href is the common case. */
export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    const key = body.toLowerCase()
    if (key.startsWith('#x')) return fromCodePoint(parseInt(key.slice(2), 16))
    if (key.startsWith('#')) return fromCodePoint(parseInt(key.slice(1), 10))
    return NAMED_ENTITIES[key] ?? whole
  })
}

function fromCodePoint(value) {
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return ''
  try {
    return String.fromCodePoint(value)
  } catch {
    return ''
  }
}

/**
 * Strip tags, decode, and collapse whitespace an HTML fragment brings with it.
 * Length belongs to DSH: its tool projects the full text as `summary` and applies
 * the deployment's `searchSummaryMaxChars` bound to the model-facing copy.
 */
function textOf(fragment) {
  return decodeEntities(String(fragment).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Resolve a DuckDuckGo href to the third-party URL it points at.
 *
 * DuckDuckGo wraps every result link in `//duckduckgo.com/l/?uddg=<encoded>`, so
 * reading the raw href would cite DuckDuckGo instead of the source the model must
 * cite. Anything that is not an absolute http(s) URL after unwrapping is dropped
 * rather than passed to the model as a citation.
 */
export function normalizeResultUrl(href) {
  const raw = decodeEntities(String(href ?? '')).trim()
  if (raw === '') return undefined
  const candidate = raw.startsWith('//') ? `https:${raw}` : raw
  const unwrapped = unwrapRedirect(candidate)
  try {
    const parsed = new URL(unwrapped)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
    return parsed.toString()
  } catch {
    return undefined
  }
}

function unwrapRedirect(url) {
  const marker = url.indexOf('?')
  if (marker === -1) return url
  try {
    const target = new URLSearchParams(url.slice(marker + 1)).get('uddg')
    return target && target.trim() !== '' ? target : url
  } catch {
    return url
  }
}

/**
 * Parse the `html.duckduckgo.com/html/` result page.
 *
 * Regex over the raw page rather than a DOM: `jsdom` is a devDependency of the
 * extension and does not exist inside the harness profile. Anchors are found
 * first and snippets searched only inside the gap after each anchor, so a page
 * whose snippet order differs still pairs title with its own snippet.
 */
export function parseDuckDuckGoHtml(html) {
  const text = String(html ?? '')
  const anchorRe = /<a\b[^>]*>/gi
  const anchors = []
  let match
  while ((match = anchorRe.exec(text)) !== null) {
    const tag = match[0]
    if (!/\bresult__a\b/.test(tag)) continue
    const href = /href="([^"]*)"/i.exec(tag)
    anchors.push({ at: match.index, tagEnd: match.index + tag.length, href: href ? href[1] : '' })
  }
  const sources = []
  const seen = new Set()
  for (let index = 0; index < anchors.length; index++) {
    const anchor = anchors[index]
    const close = text.indexOf('</a>', anchor.tagEnd)
    if (close === -1) continue
    const url = normalizeResultUrl(anchor.href)
    if (url === undefined || seen.has(url)) continue
    const title = textOf(text.slice(anchor.tagEnd, close))
    if (title === '') continue
    const nextAnchor = anchors[index + 1]
    const gapEnd = nextAnchor === undefined ? text.length : nextAnchor.at
    const snippet = text.slice(close, gapEnd).match(/<a\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i)
    const excerpt = snippet ? textOf(snippet[1]) : ''
    seen.add(url)
    sources.push({ url, title, ...(excerpt === '' ? {} : { snippet: excerpt }) })
  }
  return sources
}

/** Map one JSON engine response onto the seam's source shape. Never invents a field. */
export function parseJsonSources(engine, payload) {
  const list =
    engine === 'brave' ? payload?.web?.results ?? [] : Array.isArray(payload?.results) ? payload.results : []
  const sources = []
  const seen = new Set()
  for (const item of list) {
    const url = normalizeResultUrl(item?.url)
    if (url === undefined || seen.has(url)) continue
    const title = textOf(item?.title ?? '')
    // Brave calls the excerpt `description`, Tavily and SearXNG call it `content`;
    // whichever one carries text wins, so an empty-string field never hides the other.
    const excerptSource = [item?.description, item?.content].find((value) => typeof value === 'string' && value.trim() !== '')
    const body = textOf(excerptSource ?? '')
    // `published_date` on both sides: reading `published_at` here let an empty
    // string through as `publishedAt: ""`, which the seam renders as a date.
    const publishedAt = typeof item?.published_date === 'string' && item.published_date !== '' ? item.published_date : undefined
    seen.add(url)
    sources.push({
      url,
      ...(title === '' ? {} : { title }),
      ...(body === '' ? {} : { snippet: body }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
    })
  }
  const answer = engine === 'tavily' && typeof payload?.answer === 'string' ? payload.answer.trim() : undefined
  return { sources, ...(answer === undefined || answer === '' ? {} : { answer }) }
}

/**
 * Parse Bing's RSS answer: `<item>` with title, link, description and pubDate.
 *
 * The feed arrives on one line and wraps some fields in CDATA, so the split is on
 * the item tags and each field is unwrapped before decoding. The link never goes
 * through the text helper because normalization is for human-readable fields, not
 * a citable URL.
 */
export function parseBingRss(body) {
  const sources = []
  const seen = new Set()
  for (const [, item] of String(body ?? '').matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const rawField = (name) => {
      const match = item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'))
      if (match === null) return ''
      const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(match[1])
      // RAW, and decoded exactly once downstream: `textOf` strips the HTML tags
      // Bing wraps a snippet in and decodes only then, `normalizeResultUrl`
      // decodes the href once. Decoding here first turned an escaped
      // `&lt;div&gt;` into what looked like a tag, which `textOf` then deleted -
      // so angle-bracketed text vanished from titles and excerpts.
      return (cdata === null ? match[1] : cdata[1]).trim()
    }
    const url = normalizeResultUrl(rawField('link'))
    if (url === undefined || seen.has(url)) continue
    const title = textOf(rawField('title'))
    const excerpt = textOf(rawField('description'))
    const stamp = rawField('pubDate')
    const parsedStamp = Date.parse(stamp)
    seen.add(url)
    sources.push({
      url,
      ...(title === '' ? {} : { title }),
      ...(excerpt === '' ? {} : { snippet: excerpt }),
      ...(Number.isFinite(parsedStamp) ? { publishedAt: new Date(parsedStamp).toISOString() } : {}),
    })
  }
  return sources
}

/** The sentences these engines use when they have decided you are not a person. */
const CHALLENGE_MARKERS = [
  'bots use duckduckgo',
  'complete the following challenge',
  'checking your browser',
  'unusual traffic',
  'not a bot',
  'captcha',
]

/**
 * Whether a 200 body is an anti-bot interstitial rather than a real page with no
 * results in it. Reported apart because they need different answers: one is "try
 * another engine or configure a key", the other is "the web had nothing".
 */
export function looksLikeChallenge(body) {
  const head = String(body ?? '').slice(0, 20000).toLowerCase()
  return CHALLENGE_MARKERS.some((marker) => head.includes(marker))
}

/** Parse whatever an engine returned, in the shape that engine is contracted to answer with. */
export function parseResponse(target, bodyText) {
  if (target.engine === 'duckduckgo') return { sources: parseDuckDuckGoHtml(bodyText) }
  if (target.engine === 'bing') return { sources: parseBingRss(bodyText) }
  let payload
  try {
    payload = JSON.parse(bodyText)
  } catch {
    throw new Error(`${target.engine} answered with a body that is not JSON`)
  }
  return parseJsonSources(target.engine, payload)
}

/** Combine an AbortSignal from the caller with this engine's own timeout. */
function withTimeout(signal, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('search timeout')), timeoutMs)
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  return { signal: controller.signal, settle: () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort) } }
}

/**
 * Run one query through the cascade.
 *
 * An engine is tried in precedence order and the first one that answers with at
 * least one source wins. A transport failure, a non-2xx status or an unparseable
 * body moves to the next engine - that is what keeps `web_search` alive when the
 * keyless engine serves its bot check - while a caller abort stops the cascade
 * immediately instead of trying its luck with the rest.
 *
 * Each returned source also carries the full normalized excerpt as `summary`, the
 * seam's model-facing field. DSH's tool bounds that field with its own configured
 * `searchSummaryMaxChars`; this provider does not impose a second, shorter limit.
 *
 * @returns `{ content?, sources, truncated }` in the shape the seam documents.
 *   `truncated` records that this provider sliced the source list to the caller's
 *   `maxResults`; the seam enforces the same caller-supplied bound again.
 */
export async function runSearch({ query, maxResults, signal, env = {}, fetchImpl, onSkip } = {}) {
  const settings = readSettings(env)
  if (typeof fetchImpl !== 'function') throw new Error('search is unavailable: no fetch implementation was provided')
  const failures = []
  let answered = 0
  let sawChallenge = false
  for (const target of settings.engines) {
    const request = buildRequest(target, { query, maxResults })
    const attempt = withTimeout(signal, settings.timeoutMs)
    try {
      const response = await fetchImpl(request.url, {
        method: request.method,
        headers: request.headers,
        ...(request.body === undefined ? {} : { body: request.body }),
        redirect: 'follow',
        signal: attempt.signal,
      })
      const body = await response.text()
      // `ok` is true for DuckDuckGo's 202 challenge page, so an engine may also
      // demand one exact status; anything else is that engine failing, not an answer.
      if (!response.ok || (request.expectStatus !== undefined && response.status !== request.expectStatus)) {
        // The challenge arrives either as a 202 with the captcha page or as a 200
        // with it, so both shapes get named as what they are.
        const challenged = looksLikeChallenge(body)
        if (challenged) sawChallenge = true
        const reason = challenged ? `HTTP ${response.status} bot challenge` : `HTTP ${response.status}`
        failures.push(`${target.engine}(${reason})`)
        onSkip?.(target.engine, reason)
        continue
      }
      const parsed = parseResponse(target, body)
      // A 200 whose body is the captcha page is the SAME refusal as the 202 one
      // above, so it counts as a failure and not as an answer: an all-200
      // challenge cascade must reach the honest failure below (with the page to
      // open by hand) instead of reporting an empty web.
      if (parsed.sources.length === 0 && looksLikeChallenge(body)) {
        sawChallenge = true
        failures.push(`${target.engine}(bot challenge)`)
        onSkip?.(target.engine, 'bot challenge')
        continue
      }
      // An engine that answers with nothing has ANSWERED: only a transport error,
      // a refused status, a bot challenge or an unparseable body counts as a
      // failure. A day with no results is reported as an empty result, never as
      // a broken tool.
      answered += 1
      if (parsed.sources.length === 0) {
        failures.push(`${target.engine}(no results)`)
        onSkip?.(target.engine, 'no results')
        continue
      }
      const withSummary = parsed.sources.map((source) =>
        source.snippet === undefined ? source : { ...source, summary: source.snippet },
      )
      const capped = Number.isFinite(maxResults) && maxResults > 0 ? withSummary.slice(0, Math.floor(maxResults)) : withSummary
      return {
        ...(parsed.answer === undefined ? {} : { content: parsed.answer }),
        sources: capped,
        truncated: capped.length < withSummary.length,
      }
    } catch (error) {
      if (signal?.aborted) throw error
      failures.push(`${target.engine}(${error?.message ?? 'failed'})`)
      onSkip?.(target.engine, error?.message ?? 'failed')
    } finally {
      attempt.settle()
    }
  }
  if (answered === 0 && failures.length > 0) {
    const fixes =
      'a search needs one of VLLMC_SEARCH_SEARXNG_URL, VLLMC_SEARCH_BRAVE_API_KEY, VLLMC_SEARCH_TAVILY_API_KEY, or a keyless engine in VLLMC_SEARCH_ENGINE'
    // The honest version of "let a human deal with it": a captcha cannot be
    // answered on our behalf by a machine, and the clearance a human earns in a
    // browser belongs to that browser (this machine's challenge response sets no
    // cookie at all), so the only truthful hand-off is the page itself.
    const byHand = sawChallenge ? ` - an engine asked for a human: open https://duckduckgo.com/html/?q=${encodeURIComponent(query)} in a browser to read the results` : ''
    const error = new Error(`every configured search engine failed: ${failures.join(', ')} - ${fixes}${byHand}`)
    error.code = 'WEB_PROVIDER_FAILED'
    throw error
  }
  // Every engine answered and none had anything: an honest empty result, not a failure.
  return { sources: [], truncated: false }
}
