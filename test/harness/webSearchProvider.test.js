/**
 * The bridge's `web_search` provider (dsh/plugin/search.js + search-engines.js).
 *
 * These tests are the reason the engine code takes `env` and `fetchImpl` as
 * arguments instead of reading the environment and the network directly: every
 * assertion below runs offline and in-process against the exact module the harness
 * loads, and that module imports no `@deepseek-ai/*` package and needs no VS Code.
 *
 * The invariant that matters most is in the last two groups: with no configuration
 * at all a search still answers, and nothing on the wire ever names DeepSeek.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PROVIDER_ID,
  buildRequest,
  decodeEntities,
  looksLikeChallenge,
  normalizeResultUrl,
  parseBingRss,
  parseDuckDuckGoHtml,
  parseJsonSources,
  parseResponse,
  readSettings,
  runSearch,
} from '../../dsh/plugin/search-engines.js'
import { apply } from '../../dsh/plugin/search.js'

/** Every setting the provider reads, so a test can never inherit one from the shell. */
const ENGINE_KEYS = [
  'VLLMC_SEARCH_ENGINE',
  'VLLMC_SEARCH_SEARXNG_URL',
  'VLLMC_SEARCH_BRAVE_API_KEY',
  'BRAVE_API_KEY',
  'VLLMC_SEARCH_TAVILY_API_KEY',
  'TAVILY_API_KEY',
  'VLLMC_SEARCH_TIMEOUT_MS',
]

/** A process-free environment holding exactly the settings a case names. */
function testEnv(overrides = {}) {
  const env = {}
  for (const [key, value] of Object.entries(overrides)) {
    if (!ENGINE_KEYS.includes(key)) throw new Error(`${key} is not a setting the provider reads`)
    env[key] = value
  }
  return env
}

const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => body })

/** Results in the shape html.duckduckgo.com serves: redirect-wrapped hrefs, <b> markup, entities. */
const ddgResult = (host, path, title, snippet) => `
  <div class="result web-result"><div class="result__body">
    <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(
      `https://${host}${path}`,
    )}&amp;rut=xxx">${title}</a></h2>${
      snippet === undefined ? '' : `
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`https://${host}${path}`)}">${snippet}</a>`
    }
  </div></div>`

const DDG_PAGE = `<html><body>${ddgResult('example.com', '/one', 'First <b>result</b> title', 'A snippet with <b>bold</b> &amp; entities.')}${ddgResult(
  'example.org',
  '/two?x=1&y=2',
  'Second one',
)}</body></html>`

const DDG_THREE = `<html><body>${ddgResult('a.test', '/1', 'One', 's1')}${ddgResult('b.test', '/2', 'Two', 's2')}${ddgResult(
  'c.test',
  '/3',
  'Three',
  's3',
)}</body></html>`

/** The page DuckDuckGo actually serves this machine when it decides you are a bot. */
const DDG_BOT_CHECK =
  '<html><body><h1>DuckDuckGo</h1><p>Unfortunately, bots use DuckDuckGo too.</p>' +
  '<p>Please complete the following challenge to confirm this search was made by a human.</p>' +
  '<p>Select all squares containing a duck:</p></body></html>'

/** Bing's RSS feed, shaped as the live one arrives: one line, CDATA on some fields. */
const BING_RSS =
  `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0"><channel><title>Bing: q</title>` +
  `<item><title>vLLM</title><link>https://vllm.ai/</link><description>vLLM is a high-throughput &amp; memory-efficient engine</description>` +
  `<pubDate>Wed, 09 Dec 2026 10:56:00 GMT</pubDate></item>` +
  `<item><title><![CDATA[GitHub - vllm-project/vllm]]></title><link>https://github.com/vllm-project/vllm</link><description>CDATA item</description></item>` +
  `<item><title>no link at all</title><description>must be dropped</description></item>` +
  `</channel></rss>`

/** A Brave API response body, as the object `parseJsonSources` is contracted to read. */
const bravePage = (results) => ({ web: { results } })

describe('which engines the provider may use', () => {
  it('starts keyless: DuckDuckGo with Bing behind it, and a bounded timeout', () => {
    const settings = readSettings(testEnv())
    expect(settings.engines.map((entry) => entry.engine)).toEqual(['duckduckgo', 'bing'])
    expect(settings.engines[0]).not.toHaveProperty('apiKey')
    expect(settings.timeoutMs).toBe(20000)
    expect(settings.rejected).toEqual([])
  })

  it('puts a keyed engine ahead of the keyless floor, and honours both key spellings', () => {
    expect(readSettings(testEnv({ BRAVE_API_KEY: 'k' })).engines.map((e) => e.engine)).toEqual(['brave', 'duckduckgo', 'bing'])
    expect(readSettings(testEnv({ VLLMC_SEARCH_TAVILY_API_KEY: 'tvly', BRAVE_API_KEY: 'k' })).engines.map((e) => e.engine)).toEqual([
      'brave',
      'tavily',
      'duckduckgo',
      'bing',
    ])
  })

  it('orders the whole chain: self-hosted, then keyed, then keyless', () => {
    const settings = readSettings(testEnv({ VLLMC_SEARCH_SEARXNG_URL: 'https://searx.invalid/', BRAVE_API_KEY: 'k', TAVILY_API_KEY: 't' }))
    expect(settings.engines.map((e) => e.engine)).toEqual(['searxng', 'brave', 'tavily', 'duckduckgo', 'bing'])
    expect(settings.engines[0].baseUrl).toBe('https://searx.invalid') // the trailing slash is trimmed once
  })

  it('refuses a SearXNG base that is not an http(s) URL instead of dialling it', () => {
    const settings = readSettings(testEnv({ VLLMC_SEARCH_SEARXNG_URL: 'file:///etc/passwd' }))
    expect(settings.engines.map((e) => e.engine)).toEqual(['duckduckgo', 'bing'])
    expect(settings.rejected[0].engine).toBe('searxng')
  })

  it('honours an explicit engine choice, and falls back rather than dying when it is unconfigured', () => {
    expect(readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'tavily', TAVILY_API_KEY: 't' })).engines.map((e) => e.engine)).toEqual(['tavily'])
    const unconfigured = readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'brave' }))
    expect(unconfigured.engines.map((e) => e.engine)).toEqual(['duckduckgo', 'bing'])
    expect(unconfigured.rejected[0].reason).toMatch(/names no engine that is configured/)
  })

  it('takes the engine list as a list, which is also how a user opts out of Bing', () => {
    expect(readSettings(testEnv()).engines.map((e) => e.engine)).toEqual(['duckduckgo', 'bing'])
    expect(readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'duckduckgo' })).engines.map((e) => e.engine)).toEqual(['duckduckgo'])
    expect(readSettings(testEnv()).notices.join(' ')).toMatch(/Bing licenses its RSS output/)
    const unknown = readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'google' }))
    expect(unknown.engines.map((e) => e.engine)).toEqual(['duckduckgo', 'bing'])
    expect(unknown.rejected[0].reason).toMatch(/does not exist/)
  })

  it('tries a named chain in the order it was written, not the order we ship', () => {
    // The half of the setting that says IN WHAT ORDER is not a hint: Bing first
    // is what `bing,duckduckgo` means, even though the built-in order is the
    // other way round.
    expect(readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'bing,duckduckgo' })).engines.map((e) => e.engine)).toEqual(['bing', 'duckduckgo'])
    expect(readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'duckduckgo,brave', BRAVE_API_KEY: 'k' })).engines.map((e) => e.engine)).toEqual([
      'duckduckgo',
      'brave',
    ])
    // Repeats are one engine, at the position it was first written; case and
    // padding carry no meaning either.
    expect(readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'bing,bing' })).engines.map((e) => e.engine)).toEqual(['bing'])
    const padded = readSettings(testEnv({ VLLMC_SEARCH_ENGINE: ' DUCKDUCKGO , Bing , duckduckgo ' }))
    expect(padded.engines.map((e) => e.engine)).toEqual(['duckduckgo', 'bing'])
    expect(padded.rejected).toEqual([])
    // One unknown name is reported once, and the named ones still run.
    const mixed = readSettings(testEnv({ VLLMC_SEARCH_ENGINE: 'google,bing,google' }))
    expect(mixed.engines.map((e) => e.engine)).toEqual(['bing'])
    expect(mixed.rejected.filter((entry) => /does not exist/.test(entry.reason))).toHaveLength(1)
  })

  it('ignores a timeout it cannot trust', () => {
    expect(readSettings(testEnv({ VLLMC_SEARCH_TIMEOUT_MS: '5000' })).timeoutMs).toBe(5000)
    expect(readSettings(testEnv({ VLLMC_SEARCH_TIMEOUT_MS: '5' })).timeoutMs).toBe(20000)
    expect(readSettings(testEnv({ VLLMC_SEARCH_TIMEOUT_MS: 'soon' })).timeoutMs).toBe(20000)
  })
})

describe('what goes on the wire', () => {
  it('keeps the query out of the URL and sends no credential to the keyless engine', () => {
    const request = buildRequest({ engine: 'duckduckgo' }, { query: 'secret phrase', maxResults: 5 })
    expect(request.method).toBe('POST')
    expect(request.url).toBe('https://html.duckduckgo.com/html/')
    expect(request.url).not.toContain('secret')
    expect(request.body).toBe('q=secret%20phrase')
    expect(request.headers.Authorization).toBeUndefined()
    expect(request.headers['X-Subscription-Token']).toBeUndefined()
  })

  it('attaches each keyed engine its own credential shape', () => {
    const brave = buildRequest({ engine: 'brave', apiKey: 'brave-key' }, { query: 'q', maxResults: 3 })
    expect(brave.headers['X-Subscription-Token']).toBe('brave-key')
    expect(new URL(brave.url).searchParams.get('count')).toBe('3')
    const tavily = buildRequest({ engine: 'tavily', apiKey: 'tvly' }, { query: 'q', maxResults: undefined })
    expect(tavily.headers.Authorization).toBe('Bearer tvly')
    expect(JSON.parse(tavily.body)).not.toHaveProperty('max_results') // provider default when the caller supplies none
  })

  it('forwards the caller count without inventing a local ceiling or provider default', () => {
    const brave = buildRequest({ engine: 'brave', apiKey: 'k' }, { query: 'q', maxResults: 25 })
    expect(new URL(brave.url).searchParams.get('count')).toBe('25')
    expect(JSON.parse(buildRequest({ engine: 'tavily', apiKey: 'k' }, { query: 'q', maxResults: 25 }).body).max_results).toBe(25)
    expect(new URL(buildRequest({ engine: 'bing' }, { query: 'q', maxResults: undefined }).url).searchParams.has('count')).toBe(false)
  })

  it('builds a SearXNG JSON query against the user instance', () => {
    const request = buildRequest({ engine: 'searxng', baseUrl: 'https://searx.invalid' }, { query: 'q one', maxResults: 8 })
    const url = new URL(request.url)
    expect(url.pathname).toBe('/search')
    expect(url.searchParams.get('format')).toBe('json')
    expect(url.searchParams.get('q')).toBe('q one')
  })

  it('asks Bing for structured output and for one exact status from the keyless pages', () => {
    const bing = buildRequest({ engine: 'bing' }, { query: 'q one', maxResults: 6 })
    const url = new URL(bing.url)
    expect(url.pathname).toBe('/search')
    expect(url.searchParams.get('format')).toBe('rss')
    expect(url.searchParams.get('count')).toBe('6')
    expect(bing.expectStatus).toBe(200)
    // DuckDuckGo answers its challenge with 202, which `response.ok` would accept.
    expect(buildRequest({ engine: 'duckduckgo' }, { query: 'q' }).expectStatus).toBe(200)
    expect(buildRequest({ engine: 'brave', apiKey: 'k' }, { query: 'q' }).expectStatus).toBeUndefined()
  })

  it('names no DeepSeek endpoint from any engine', () => {
    const wire = [
      buildRequest({ engine: 'duckduckgo' }, { query: 'q' }),
      buildRequest({ engine: 'brave', apiKey: 'k' }, { query: 'q' }),
      buildRequest({ engine: 'tavily', apiKey: 'k' }, { query: 'q' }),
      buildRequest({ engine: 'searxng', baseUrl: 'https://searx.invalid' }, { query: 'q' }),
    ]
      .map((request) => `${request.url} ${request.body ?? ''}`)
      .join(' ')
      .toLowerCase()
    expect(wire).not.toContain('deepseek')
  })
})

describe('a search result the model can cite', () => {
  it('unwraps the redirect DuckDuckGo hides the real URL behind', () => {
    expect(normalizeResultUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%26b%3D1&amp;rut=x')).toBe('https://example.com/a&b=1')
    expect(normalizeResultUrl('//example.net/path')).toBe('https://example.net/path')
    expect(normalizeResultUrl('javascript:alert(1)')).toBeUndefined()
    expect(normalizeResultUrl('/relative/path')).toBeUndefined()
  })

  it('decodes the entities a raw href carries', () => {
    expect(decodeEntities('a &amp; b &#39;c&#39; &#x27;d&#39;')).toBe("a & b 'c' 'd'")
  })

  it('pairs each DuckDuckGo title with its own snippet and drops the markup', () => {
    const sources = parseDuckDuckGoHtml(DDG_PAGE)
    expect(sources).toHaveLength(2)
    expect(sources[0]).toEqual({ url: 'https://example.com/one', title: 'First result title', snippet: 'A snippet with bold & entities.' })
    expect(sources[1].url).toBe('https://example.org/two?x=1&y=2')
    expect(sources[1].snippet).toBeUndefined() // a source never gets an invented excerpt
  })

  it('reads the bot-check page as zero results, which is what starts the cascade', () => {
    expect(parseDuckDuckGoHtml(DDG_BOT_CHECK)).toEqual([])
  })

  it('maps Brave, Tavily and SearXNG JSON onto one shape', () => {
    const brave = parseJsonSources('brave', bravePage([{ title: 'B', url: 'https://b.test/', description: 'brave text', age: '2 days ago' }]))
    expect(brave.sources[0]).toEqual({ url: 'https://b.test/', title: 'B', snippet: 'brave text' }) // a relative age is not an ISO date
    const tavily = parseJsonSources('tavily', {
      answer: 'Because of X.',
      results: [{ title: 'T', url: 'https://t.test', content: 'tavily text', published_date: '2026-01-02' }],
    })
    expect(tavily.answer).toBe('Because of X.')
    expect(tavily.sources[0].publishedAt).toBe('2026-01-02')
    expect(parseJsonSources('searxng', { results: [{ title: 'S', url: 'https://s.test', content: '   ' }] }).sources[0]).toEqual({
      url: 'https://s.test/',
      title: 'S',
    })
  })

  it('omits publishedAt for an empty published_date instead of citing "" as a date', () => {
    // `item.published_at` next to `item.published_date` made the empty-string
    // guard always true, so `publishedAt: ""` reached the model as a citation.
    const bare = parseJsonSources('tavily', { results: [{ title: 'T', url: 'https://t.test', content: 'c', published_date: '' }] })
    expect(bare.sources[0]).toEqual({ url: 'https://t.test/', title: 'T', snippet: 'c' })
    expect('publishedAt' in bare.sources[0]).toBe(false)
    const searxng = parseJsonSources('searxng', { results: [{ title: 'S', url: 'https://s.test', published_date: '' }] })
    expect(searxng.sources[0]).toEqual({ url: 'https://s.test/', title: 'S' })
  })

  it('reads Bing RSS, unwraps CDATA, and drops an item with no citeable URL', () => {
    const sources = parseBingRss(BING_RSS)
    expect(sources).toHaveLength(2)
    expect(sources[0]).toEqual({
      url: 'https://vllm.ai/',
      title: 'vLLM',
      snippet: 'vLLM is a high-throughput & memory-efficient engine',
      publishedAt: '2026-12-09T10:56:00.000Z', // the RFC-822 stamp normalised, not passed through
    })
    expect(sources[1]).toEqual({ url: 'https://github.com/vllm-project/vllm', title: 'GitHub - vllm-project/vllm', snippet: 'CDATA item' })
  })

  it('keeps angle-bracketed text an RSS field escaped, instead of deleting it', () => {
    // Decoding inside the field reader and again in `textOf` is one decode too
    // many: `&lt;div&gt;` became a tag, and the tag stripper removed the words
    // the user needs. One decode, after the tags are gone, keeps them.
    const feed =
      `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel>` +
      `<item><title>Generics: &lt;div&gt; and Array&lt;string&gt; in TS</title>` +
      `<link>https://ts.test/generics?a=1&amp;b=2</link>` +
      `<description><![CDATA[Wrap it in <em>&lt;div&gt;</em> and pass an Array&lt;string&gt;.]]></description></item>` +
      `</channel></rss>`
    const sources = parseBingRss(feed)
    expect(sources).toHaveLength(1)
    expect(sources[0].title).toBe('Generics: <div> and Array<string> in TS')
    expect(sources[0].snippet).toBe('Wrap it in <div> and pass an Array<string>.')
    // The link decodes exactly once too: one `&`, not a re-decoded mess.
    expect(sources[0].url).toBe('https://ts.test/generics?a=1&b=2')
  })

  it('calls an anti-bot page what it is, and leaves a genuinely empty page as empty', () => {
    expect(looksLikeChallenge(DDG_BOT_CHECK)).toBe(true)
    expect(looksLikeChallenge('<html><body>No results found for q</body></html>')).toBe(false)
    expect(looksLikeChallenge('')).toBe(false)
  })

  it('reports an unparseable JSON body as that engine failing, not as zero results', () => {
    expect(() => parseResponse({ engine: 'brave' }, '<html>nope</html>')).toThrow(/not JSON/)
  })
})

describe('the cascade', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('answers from the keyless engine with nothing configured', async () => {
    const fetchImpl = vi.fn(async () => response(DDG_PAGE))
    const result = await runSearch({ query: 'anything', maxResults: 8, env: testEnv(), fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(result.sources).toHaveLength(2)
    expect(result.truncated).toBe(false)
    expect(result.sources[0].url).toBe('https://example.com/one')
  })

  it('keeps the full provider excerpt and exposes it as the seam summary for DSH to bound', async () => {
    const title = `Provider title: ${'long title '.repeat(35).trim()}`
    const excerpt = 'Detailed provider evidence. '.repeat(28).trim()
    const fetchImpl = vi.fn(async () => response(JSON.stringify(bravePage([{ title, url: 'https://long.test/article', description: excerpt }]))))
    const result = await runSearch({ query: 'q', env: testEnv({ BRAVE_API_KEY: 'k' }), fetchImpl })
    expect(result.sources).toHaveLength(1)
    expect(result.sources[0].title).toBe(title)
    expect(result.sources[0].snippet).toBe(excerpt)
    expect(result.sources[0].summary).toBe(excerpt)
    expect(result.sources[0].snippet.length).toBeGreaterThan(400)
    expect(result.sources[0].title.length).toBeGreaterThan(300)
    expect(result.sources[0].snippet).not.toMatch(/…$/)
  })

  it('caps at maxResults and says so', async () => {
    const result = await runSearch({ query: 'q', maxResults: 2, env: testEnv(), fetchImpl: async () => response(DDG_THREE) })
    expect(result.sources.map((source) => source.url)).toEqual(['https://a.test/1', 'https://b.test/2'])
    expect(result.truncated).toBe(true)
  })

  it('steps past an engine that errors and past one that answered with nothing', async () => {
    const calls = []
    const skipped = []
    const fetchImpl = vi.fn(async (url) => {
      calls.push(String(url))
      if (String(url).includes('searx.invalid')) throw new Error('ECONNREFUSED')
      if (String(url).includes('api.search.brave')) return response(JSON.stringify(bravePage([])))
      return response(DDG_PAGE)
    })
    const result = await runSearch({
      query: 'q',
      maxResults: 4,
      env: testEnv({ VLLMC_SEARCH_SEARXNG_URL: 'https://searx.invalid', BRAVE_API_KEY: 'k' }),
      fetchImpl,
      onSkip: (engine, reason) => skipped.push(`${engine}:${reason}`),
    })
    // Configured engines first, the keyless floor last - so the keyless engine is
    // what a paid engine has to decline before it gets its turn.
    expect(calls[0]).toContain('searx.invalid')
    expect(calls[1]).toContain('api.search.brave.com')
    expect(calls[2]).toContain('html.duckduckgo.com')
    expect(result.sources[0].url).toBe('https://example.com/one')
    expect(skipped).toEqual(['searxng:ECONNREFUSED', 'brave:no results'])
  })

  it('does not dial the keyless engine once a configured one has answered', async () => {
    const fetchImpl = vi.fn(async () => response(JSON.stringify(bravePage([{ title: 'From Brave', url: 'https://brave.test/', description: 'd' }]))))
    const result = await runSearch({ query: 'q', env: testEnv({ BRAVE_API_KEY: 'k' }), fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0][0])).toContain('api.search.brave.com')
    expect(result.sources[0].title).toBe('From Brave')
  })

  it('treats a non-2xx answer as that engine failing', async () => {
    const result = await runSearch({
      query: 'q',
      env: testEnv({ BRAVE_API_KEY: 'k' }),
      fetchImpl: vi.fn(async (url) => (String(url).includes('brave') ? response('{"detail":"quota"}', 429) : response(DDG_PAGE))),
    })
    expect(result.sources).toHaveLength(2)
  })

  it('fails honestly, naming every engine and the way out, when none of them work', async () => {
    const failure = await runSearch({ query: 'q', env: testEnv({ BRAVE_API_KEY: 'k' }), fetchImpl: async () => response('boom', 500) }).catch(
      (error) => error,
    )
    expect(failure.code).toBe('WEB_PROVIDER_FAILED')
    expect(failure.message).toContain('duckduckgo(HTTP 500)')
    expect(failure.message).toContain('brave(HTTP 500)')
    expect(failure.message).toMatch(/VLLMC_SEARCH_/) // tells the user what would fix it
    expect(failure.message).not.toContain('in a browser') // no captcha seen, no page offered
  })

  it('returns an honest empty result when every engine answered with nothing', async () => {
    const result = await runSearch({
      query: 'q',
      env: testEnv({ BRAVE_API_KEY: 'k' }),
      fetchImpl: async (url) => (String(url).includes('brave') ? response('{"web":{"results":[]}}') : response(DDG_BOT_CHECK)),
    })
    expect(result).toEqual({ sources: [], truncated: false })
  })

  it('refuses the DuckDuckGo challenge page and falls through to the keyless fallback', async () => {
    const calls = []
    const skipped = []
    const fetchImpl = vi.fn(async (url) => {
      calls.push(String(url))
      // The live shape this machine is getting right now: HTTP 202, and a captcha page.
      if (String(url).includes('duckduckgo')) return response(DDG_BOT_CHECK, 202)
      return response(BING_RSS)
    })
    const result = await runSearch({
      query: 'q',
      env: testEnv(),
      fetchImpl,
      onSkip: (engine, reason) => skipped.push(`${engine}:${reason}`),
    })
    expect(calls[0]).toContain('html.duckduckgo.com')
    expect(calls[1]).toContain('bing.com')
    expect(skipped).toEqual(['duckduckgo:HTTP 202 bot challenge'])
    expect(result.sources[0].url).toBe('https://vllm.ai/')
  })

  it('names a 200 interstitial a bot challenge and fails the way a challenge must', async () => {
    const skipped = []
    // The shape a challenge service starts answering with the moment it stops
    // bothering with 202: every engine HTTP 200, every body the captcha page.
    // Counting that as "answered" used to return an empty web and hide the fact
    // that nothing ever answered at all.
    const failure = await runSearch({
      query: 'q',
      env: testEnv(),
      fetchImpl: async () => response(DDG_BOT_CHECK),
      onSkip: (engine, reason) => skipped.push(`${engine}:${reason}`),
    }).catch((error) => error)
    expect(skipped).toEqual(['duckduckgo:bot challenge', 'bing:bot challenge'])
    expect(failure.code).toBe('WEB_PROVIDER_FAILED')
    expect(failure.message).toContain('duckduckgo(bot challenge)')
    expect(failure.message).toContain('bing(bot challenge)')
    // The hand-off the 202 shape gets: the page itself, for a human to read.
    expect(failure.message).toContain('in a browser')
    expect(failure.message).toContain('https://duckduckgo.com/html/?q=q')
  })

  it('hands a captcha to a human honestly: the failure offers the page, never a bypass', async () => {
    const failure = await runSearch({ query: 'vllm kv cache', env: testEnv(), fetchImpl: async () => response(DDG_BOT_CHECK, 202) }).catch((error) => error)
    expect(failure.code).toBe('WEB_PROVIDER_FAILED')
    expect(failure.message).toContain('https://duckduckgo.com/html/?q=vllm%20kv%20cache')
    expect(failure.message).toContain('in a browser')
  })

  it('stops the cascade on a caller abort instead of trying its luck with the next engine', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn(async (_url, init) => {
      expect(init.signal.aborted).toBe(true)
      throw new Error('aborted')
    })
    await expect(runSearch({ query: 'q', signal: controller.signal, env: testEnv({ BRAVE_API_KEY: 'k' }), fetchImpl })).rejects.toThrow(/aborted/)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

describe('the plugin row the harness mounts', () => {
  afterEach(() => vi.unstubAllGlobals())

  /**
   * The two arguments cordis hands a plugin, with the process environment scoped to
   * exactly the settings the case names - `apply` reads `process.env`, so that is
   * the seam a test has to own.
   */
  function harness(overrides = {}) {
    const registered = []
    const logs = []
    const effects = []
    const previous = new Map(ENGINE_KEYS.map((key) => [key, process.env[key]]))
    for (const key of ENGINE_KEYS) delete process.env[key]
    Object.assign(process.env, testEnv(overrides))
    return {
      registered,
      logged: () => logs.join(' '),
      runEffects: () => effects.splice(0).forEach((fn) => fn()),
      dispose() {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      },
      ctx: {
        web: {
          registerSearchProvider: (provider) => {
            registered.push(provider)
            return () => registered.splice(registered.indexOf(provider), 1)
          },
        },
        // cordis' contract (fiber.d.ts): `effect(execute)` runs `execute` now and
        // disposes the function it returns when the fiber goes away.
        effect: (fn) => {
          const cleanup = fn()
          if (typeof cleanup === 'function') effects.push(cleanup)
        },
        logger: {
          info: (line) => logs.push(`info ${line}`),
          warn: (line) => logs.push(`warn ${line}`),
          error: (line) => logs.push(`error ${line}`),
        },
      },
    }
  }

  it('registers the provider the seam documents, and unregisters with the fiber', async () => {
    const fixture = harness()
    try {
      apply(fixture.ctx)
      expect(fixture.registered).toHaveLength(1)
      const provider = fixture.registered[0]
      expect(provider.id).toBe(PROVIDER_ID)
      expect(provider.available()).toBe(true) // keyless: there is no "not configured" state to be in
      await expect(provider.ready('vllmc')).resolves.toBe(true)
      expect(fixture.logged()).toContain(PROVIDER_ID)
      expect(fixture.logged()).toMatch(/duckduckgo/) // it says which engine the queries go to
      fixture.runEffects()
      expect(fixture.registered).toHaveLength(0) // the disposer really unregisters
    } finally {
      fixture.dispose()
    }
  })

  it('serves a search through the seam shape, keeping the query out of the log', async () => {
    const fixture = harness()
    try {
      apply(fixture.ctx)
      vi.stubGlobal('fetch', vi.fn(async () => response(DDG_PAGE)))
      const result = await fixture.registered[0].search({ query: 'a private question', maxResults: 8 })
      expect(result.sources[0].url).toBe('https://example.com/one')
      expect(fixture.logged()).not.toContain('a private question')
    } finally {
      fixture.dispose()
    }
  })

  it('says what it ignored instead of silently dropping a setting', () => {
    const fixture = harness({ VLLMC_SEARCH_SEARXNG_URL: 'not-a-url' })
    try {
      apply(fixture.ctx)
      expect(fixture.logged()).toMatch(/warn.*searxng/)
    } finally {
      fixture.dispose()
    }
  })

  it('does nothing at all when the composition has no search registry to register with', () => {
    const logs = []
    expect(() => apply({ web: {}, effect: () => {}, logger: { warn: (line) => logs.push(line), info: () => {}, error: () => {} } })).not.toThrow()
    expect(logs.join(' ')).toMatch(/web seam/)
  })
})
