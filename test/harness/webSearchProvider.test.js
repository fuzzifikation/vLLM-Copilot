/**
 * The `web_search` arbiter (dsh/plugin/search.js).
 *
 * This suite replaced 35 cases that exercised an engine chain we deleted: cascade
 * parsing, ordering, HTML and RSS parsers, challenge detection, and the query
 * privacy of successful logs. What that code promised, no code promises anymore.
 * What is left to promise is narrower and heavier, so the cases are few:
 *
 * 1. We never send anything. This is the product's claim on the harness, so the
 *    first thing every case does is install a tripwire over `fetch`.
 * 2. We never shadow someone else's provider. DSH throws `WEB_PROVIDER_AMBIGUOUS`
 *    rather than preferring either of two usable providers, so a constant
 *    `available() = true` would break a provider plugin the user installed, and
 *    it would break it on every search rather than in a way anyone could trace.
 * 3. `hide` actually answers false, because that single boolean is what keeps the
 *    tool away from model steps without a composition patch or a restart.
 * 4. Guidance names no destination we own and never carries a query.
 *
 * The doubles are hand-written on purpose: the module imports no `@deepseek-ai/*`
 * package and needs no editor, so the real contract under test is the one
 * `dsh-web` and `dsh-tool-web` document, cited at each assertion.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { apply, GUIDANCE, PROVIDER_ID } from '../../dsh/plugin/search.js'

const MODE_KEY = 'VLLMC_WEB_SEARCH'

/**
 * A harness double. `others` are other registered search provider ids, and the
 * listing mirrors dsh-web's behavior of listing every registered provider,
 * available or not (`dsh-web/src/types.ts:191`).
 */
function harness({ others = [], listing = 'present', env = {} } = {}) {
  const otherIds = () => (typeof others === 'function' ? others() : others)
  const saved = process.env[MODE_KEY]
  delete process.env[MODE_KEY]
  for (const [key, value] of Object.entries(env)) process.env[key] = value

  const logs = []
  let registered = null
  const fetchCalls = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (...args) => {
    fetchCalls.push(args)
    throw new Error('the arbiter must never make a request')
  }

  const ctx = {
    web: {
      registerSearchProvider(provider) {
        if (registered) throw new Error('WEB_DUPLICATE_PROVIDER')
        registered = provider
        return () => {
          registered = null
        }
      },
      ...(listing === 'present'
        ? {
            listProviders: () => ({
              search: [...(registered ? [{ id: registered.id }] : []), ...otherIds().map((id) => ({ id }))],
              fetch: [{ id: 'http' }],
            }),
          }
        : {}),
    },
    /** cordis effect(): run the callback now, dispose on teardown. */
    effect(fn) {
      const dispose = fn()
      ctx._dispose = dispose
      return dispose
    },
    logger: {
      info: (m) => logs.push(['info', String(m)]),
      warn: (m) => logs.push(['warn', String(m)]),
      error: (m) => logs.push(['error', String(m)]),
    },
  }

  apply(ctx)

  return {
    provider: () => registered,
    logs,
    fetchCalls,
    /** What DSH would see when it lists providers, including us if still registered. */
    listed: () => (listing === 'present' ? ctx.web.listProviders().search.map((p) => p.id) : undefined),
    dispose: () => ctx._dispose(),
    restore() {
      globalThis.fetch = realFetch
      if (saved === undefined) delete process.env[MODE_KEY]
      else process.env[MODE_KEY] = saved
    },
  }
}

let active = []

function open(options) {
  const h = harness(options)
  active.push(h)
  return h
}

afterEach(() => {
  for (const h of active) h.restore()
  active = []
})

describe('the arbiter sends nothing', () => {
  it('answers a search with guidance and opens no connection', async () => {
    const h = open()
    const result = await h.provider().search({ query: 'the users secret project name', maxResults: 5 }, new AbortController().signal)

    expect(h.fetchCalls).toEqual([])
    // toStrictEqual, not toEqual: dsh requires `truncated` on the result
    // (dsh-web/src/types.ts:62) and treats an undefined-valued key as a violation,
    // while toEqual calls a missing key and an undefined one the same value. The
    // first version of this file shipped that bug past a green suite.
    expect(result).toStrictEqual({ content: GUIDANCE, sources: [], truncated: false })
    expect('truncated' in result).toBe(true)
  })

  it('is available and ready under the default mode, without asking the network', () => {
    const h = open()
    expect(h.provider().available()).toBe(true)
    expect(h.fetchCalls).toEqual([])
  })

  it('keeps the guidance free of any destination we own and of the query', () => {
    expect(GUIDANCE).not.toMatch(/deepseek\.com|api\.deepseek|DEEPSEEK_API_KEY/i)
    expect(GUIDANCE).not.toMatch(/duckduckgo|bing\.com|html\.duckduckgo|firecrawl|tavily|brave/i)
    // The answer routes a human to our own page instead of trying to be the
    // instructions: a tool result cannot warn about the plugin field's traps.
    expect(GUIDANCE).toContain('First Steps')
    // The model is told to stop, because retrying a refusal spends a turn.
    expect(GUIDANCE).toMatch(/do not retry/i)
  })
})

describe('it never shadows another provider', () => {
  it('leaves the usable set the moment any other provider registers', () => {
    const h = open({ others: ['someone-elses-search'] })
    // dsh-web filters on available() at selection time (index.ts:317) and throws
    // WEB_PROVIDER_AMBIGUOUS for two usable providers, so this boolean is the
    // difference between the user's plugin working and both providers failing.
    expect(h.provider().available()).toBe(false)
  })

  it('does not count itself as another provider', () => {
    const h = open()
    expect(h.listed()).toEqual([PROVIDER_ID])
    expect(h.provider().available()).toBe(true)
  })

  it('returns when the other provider goes away, with no restart', () => {
    let others = ['someone-elses-search']
    const h = open({ others: () => others })
    expect(h.provider().available()).toBe(false)
    others = []
    // available() is a live answer, so availability tracks registration and the
    // guidance returns as soon as the user removes their plugin.
    expect(h.provider().available()).toBe(true)
  })
})

describe('modes', () => {
  it('hides the tool when VLLMC_WEB_SEARCH=hide, because ready() is the visibility gate', async () => {
    const h = open({ env: { [MODE_KEY]: 'hide' } })
    // dsh-tool-web offers web_search only while searchReady() answers true for the
    // route and re-checks on web/providers-changed (README:83), so this is the
    // whole mechanism: no patch row, no drained restart.
    expect(await h.provider().ready(undefined)).toBe(false)
  })

  it('offers the tool in guide mode, the default', async () => {
    const h = open()
    expect(await h.provider().ready('vllmc')).toBe(true)
  })

  it('reads the mode once at activation, so a change needs the environment restart', async () => {
    const h = open()
    process.env[MODE_KEY] = 'hide'
    expect(await h.provider().ready(undefined)).toBe(true)
  })
})

describe('registration and drift', () => {
  it('registers once under its own id and unregisters on dispose', async () => {
    const h = open()
    expect(h.provider().id).toBe(PROVIDER_ID)
    expect(await h.provider().search({ query: 'x' })).toStrictEqual({ content: GUIDANCE, sources: [], truncated: false })
    h.dispose()
    expect(h.provider()).toBe(null)
  })

  it('says so loudly if the listing seam disappears rather than colliding in silence', () => {
    const h = open({ listing: 'missing' })
    expect(h.provider().available()).toBe(true)
    const warning = h.logs.find(([level, m]) => level === 'warn' && m.includes('listProviders'))
    expect(warning, 'a moved seam must be reported, not worked around').toBeDefined()
    expect(warning[1]).toMatch(/WEB_PROVIDER_AMBIGUOUS|collide/)
  })

  it('does not touch the registry when the web seam is absent', () => {
    const logs = []
    apply({ web: undefined, logger: { warn: (m) => logs.push(String(m)) }, effect: () => {} })
    expect(logs.join(' ')).toMatch(/no search provider registry/)
  })
})
