/**
 * The `web_search` half of the vLLM-Copilot adapter bundle: an arbiter, not a
 * search engine. It registers no backend, sends no query anywhere, and exists so
 * that the absence of search is a deliberate, explained state instead of an
 * accident, while never standing between the user and somebody else's provider.
 *
 * Why this shape, and why not a search chain of our own.
 *
 * vLLM-Copilot's promise is that model traffic goes only to the servers the user
 * added. A web search is a different destination, chosen by a different contract,
 * and until now we ran it ourselves: a keyless DuckDuckGo scrape with a keyless
 * Bing RSS scrape behind it. Both violated the vendor terms they were reading
 * (Bing's own RSS body states the results may be used only for "rendering Bing
 * results within an RSS aggregator for your personal, non-commercial use"), and
 * both returned junk: on 2026-12-23 that chain served ten homepages for six
 * technical queries, and Bing's RSS answered `vllm context window` with ten
 * Wikipedia front pages. The chain is deleted rather than re-tuned.
 *
 * The provider a user installs later is theirs, and DSH's selection rules make
 * any provider we ship a hazard to it. `resolveProvider` takes a configured id,
 * then the usable provider preferred for the request's route, then the unique
 * usable provider, and with two usable providers and no configured id it throws
 * `WEB_PROVIDER_AMBIGUOUS`: never first-wins (`dsh-web/src/index.ts:305`,
 * `dsh/docs/subsystems/web.md:136`). So a second provider does not lose a race,
 * it breaks both. That is why `available()` below is a live answer rather than a
 * constant.
 *
 * Three certified seam facts make a runtime arbiter possible at all, and the
 * boot rail asserts the ones that would rot silently:
 *
 * - `ctx.web.listProviders()` is a public listing of registered providers per
 *   capability (`dsh-web/src/index.ts:174`), and an unavailable provider stays
 *   listed (`types.ts:191`), so "someone else is here" is visible but "is their
 *   provider usable" is not.
 * - `available()` is evaluated at selection time (`index.ts:317`), so answering
 *   false the moment another provider is registered removes us from the usable
 *   set with no race against registration order, and no dispose dance.
 * - `ready()` decides tool visibility, not just credentials: `dsh-tool-web`
 *   offers `web_search` to an agent only while `searchReady()` answers true for
 *   its route, re-checks on `web/providers-changed`, and a step that starts
 *   after a false answer neither declares nor dispatches the tool
 *   (`dsh-tool-web/README.md:83`, `dsh/docs/subsystems/web.md:134`). So `hide`
 *   needs no composition patch and no drained restart, and the earlier plan to
 *   override the `tool-web` row's own config is abandoned: that patch would have
 *   had to restate `fetch: true` and `searchTimeoutMs: 60000`, because a later
 *   patch entry replaces a row's config map instead of merging it.
 *
 * Selection failure still answers ready (`index.ts:300`), which is upstream
 * entry 7: with no provider at all the tool is offered anyway and the model
 * receives `WEB_PROVIDER_UNAVAILABLE`. Registering nothing would leave the user
 * with that bare code. Registering this answers the same moment with a sentence
 * that tells them what to install, which is the whole point of `guide`.
 *
 * Modes, one environment variable read once at activation, so a change needs the
 * drained restart that every harness environment change already needs:
 *
 * - `VLLMC_WEB_SEARCH=guide` (default): the tool is offered, and a call returns
 *   the guidance text as the result. Nothing is searched, so nothing is billed.
 * - `VLLMC_WEB_SEARCH=hide`: `ready()` answers false, and DSH withholds the tool
 *   from model steps entirely. The model then never tries, and the pointer lives
 *   in the editor's Privacy view instead.
 *
 * What may never happen here: one outbound request. The suite in
 * `test/harness/webSearchProvider.test.js` holds a tripwire over `fetch` for
 * exactly that reason, because this file's only job that a user can be promised
 * on is that it sends nothing.
 */

export const inject = ['web']

/** Registry key. Distinct from the retired engine provider id `vllmc`. */
export const PROVIDER_ID = 'vllmc-none'

/** What DSH's provider picker shows beside this entry. */
export const PROVIDER_TITLE = 'vLLM-Copilot (registers no search backend)'

/**
 * The tool result. `WebSearchResult.content` is the provider answer text and
 * `formatSearchOutput` renders it first, so this reaches the model verbatim
 * (`dsh-tool-web/src/search.ts:87`). It names no vendor as our recommendation
 * and no destination as ours, and it ends by telling the model not to retry,
 * because a retry of a refusal is a wasted turn.
 *
 * That renderer also appends one standing line to every search result, "Cite the
 * relevant URLs above as markdown links in your answer" (`search.ts:107`), with no
 * condition on there being any URLs above it. Verified live on an installed
 * working-tree build on 2026-12-23, where it landed directly under this sentence and a
 * model that obeys it has nothing to cite but the incentive to invent something. So
 * the answer states plainly that it carries no URLs. That is our own text answering
 * for itself, not a clamp on an upstream decision (standing ruling 2026-12-22), and
 * the renderer's unconditional line is filed upstream as entry 8.
 *
 * The text routes to the First Steps page and names no market and no provider, which
 * is both a fact about the product and a rule about this surface: a tool result is
 * product surface, and product surfaces name no vendor. The facts behind the routing
 * were verified on 2026-12-23 against a fresh composition. DSH's plugins page is
 * always there (`ui-plugin-manager` is a row of `@deepseek-ai/dsh-web-app`, and no
 * `PRIVACY_ROWS` or `DEPENDENT_ROWS` entry disables it), but a browsable catalog is
 * not: upstream's Discover tab lives in
 * `@deepseek-ai/dsh-experimental-plugin-market-bundle`, disabled by default and empty
 * until someone configures indexes, and the market on this developer's machine is
 * `dshmarket`, a third-party plugin installed by hand from a bare npm spec. So
 * "install it from the market" would send a new user to a window that does not exist
 * yet, while the page can carry the two real routes with what each one costs.
 */
export const GUIDANCE =
  'Web search is not configured, and vLLM-Copilot does not configure it on your behalf. ' +
  'This extension sends model traffic only to the servers the user added in its settings; a web ' +
  'search leaves for a different destination under different terms, so choosing it is the user ' +
  'decision and always has been. This answer is the whole of what our own web_search does: no ' +
  'query is sent anywhere, and none of it is a technical failure. To turn search on, tell the user ' +
  'to open "First Steps" in the DeepSeek Harness section of their editor sidebar. That page starts ' +
  'with getting a plugin directory installed, because a fresh harness has no way to look for one, ' +
  'and then names the provider routes and what each one costs. Nothing else changes and no restart ' +
  'is needed: web_search becomes real as soon as a provider registers. ' +
  'This result carries no sources and no URLs, so cite nothing and invent none. ' +
  'Tell the user this, in the language they are writing in. Do not retry this call, and do not ' +
  'report it as a technical failure.'

export function apply(ctx) {
  if (typeof ctx.web?.registerSearchProvider !== 'function') {
    ctx.logger?.warn('vllmc search: the web seam exposes no search provider registry, so nothing is offered and nothing is changed')
    return
  }

  const hide = (process.env.VLLMC_WEB_SEARCH ?? '').trim().toLowerCase() === 'hide'
  let warnedAboutListing = false

  /**
   * Whether some other search provider has registered. Claiming the space anyway
   * when the listing seam is gone would shadow a community plugin and throw
   * `WEB_PROVIDER_AMBIGUOUS` on every one of the user's searches, so a missing
   * listing keeps us useful and says so loudly instead of staying quiet.
   */
  function anotherProviderRegistered() {
    const listed = typeof ctx.web.listProviders === 'function' ? ctx.web.listProviders() : undefined
    if (listed?.search === undefined) {
      if (!warnedAboutListing) {
        warnedAboutListing = true
        ctx.logger?.warn('vllmc search: ctx.web.listProviders() is unavailable, so this entry cannot tell whether another search provider is registered and will keep answering with guidance; if dsh moved or renamed that seam, a second provider may now collide with it')
      }
      return false
    }
    return listed.search.some((provider) => provider.id !== PROVIDER_ID)
  }

  const provider = {
    id: PROVIDER_ID,
    title: PROVIDER_TITLE,
    // Live, not constant: this is what keeps us out of the way of a real provider.
    available: () => !anotherProviderRegistered(),
    // False and dsh-tool-web withholds web_search from model steps for this route.
    ready: async () => !hide,
    search: async () => {
      // `truncated` is a REQUIRED field of `WebSearchResult` (dsh-web/src/types.ts:62),
      // and dsh-tool-web copies it into the tool output that dsh then validates as
      // lossless JSON. Omitting it, or setting it to undefined, makes our own result
      // invalid, so the model reads a rejection where this file promises a sentence.
      // Vitest's toEqual cannot tell an absent key from an undefined one, which is why
      // the unit suite passed while the boot rail went red: the rail in
      // scripts/harness/step2-boot-check.mjs is the gate that guards this line.
      return { content: GUIDANCE, sources: [], truncated: false }
    },
  }

  const dispose = ctx.web.registerSearchProvider(provider)
  ctx.effect(() => () => dispose())

  ctx.logger?.info(
    hide
      ? `vllmc search: no search backend is registered by vLLM-Copilot by design, and VLLMC_WEB_SEARCH=hide keeps web_search away from the model until the user installs a provider plugin`
      : `vllmc search: no search backend is registered by vLLM-Copilot by design; a web_search call returns guidance instead of results, and any provider plugin the user installs takes the slot with no restart`,
  )
}
