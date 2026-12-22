/**
 * The `web_search` half of the vLLM-Copilot adapter bundle: registers a
 * DeepSeek-free search provider on `ctx.web`.
 *
 * Why this exists. The shipped composition pins `web_search` to a DeepSeek search
 * provider (dsh-base: `web.searchProvider: deepseek-official`), and the bridge
 * disables every row that reaches a DeepSeek service - including the provider that
 * would answer that pin. What that leaves behind is the worst failure mode: the
 * readiness seam treats a provider-SELECTION failure as "ready", so `web_search`
 * is still offered to the model on every request and then fails every call
 * (certified on 0.2.2-rc.1 as `WEB_PROVIDER_CONFIGURED_MISSING: configured web
 * provider "deepseek-official" is not registered`). 0.2.2-rc.5 deleted the pin, so
 * the one usable provider is auto-selected with no config patch - and this is that
 * provider.
 *
 * Why its own row. A search provider that fails to register must never take the
 * LLM adapter down with it, so it is a sibling bundle entry
 * (`dsh-adapter-vllmc/search`) rather than extra code in
 * `index.js`, which injects only `llm`. Cordis activates a plugin only when its
 * injected services exist, so a composition without the web seam simply never
 * activates this row, and chat routing is untouched either way.
 *
 * Certified contract facts (dsh 0.2.2-rc.5, `@deepseek-ai/dsh-web`): the provider
 * is `{ id, available(), ready?(), search({ query, maxResults }, signal) }`;
 * `registerSearchProvider` returns a disposer bound to the calling fiber; the seam
 * truncates `sources[]` to `maxResults` itself; `available()` and `ready()` must
 * not touch the network, because the harness calls them while assembling a model
 * request.
 */
import { PROVIDER_ID, readSettings, runSearch } from './search-engines.js'

export const inject = ['web']

export function apply(ctx) {
  if (typeof ctx.web?.registerSearchProvider !== 'function') {
    ctx.logger?.warn('vllmc search: the web seam exposes no search provider registry, so web_search keeps its default behaviour')
    return
  }
  const settings = readSettings(process.env)
  for (const rejection of settings.rejected) {
    ctx.logger?.warn(`vllmc search: ignoring the ${rejection.engine} setting (${rejection.reason})`)
  }
  for (const notice of settings.notices) {
    ctx.logger?.warn(`vllmc search: ${notice}`)
  }
  const provider = {
    id: PROVIDER_ID,
    // Keyless by default, so there is no "not configured" state to be in.
    available: () => true,
    ready: async () => true,
    search: (request, signal) =>
      runSearch({
        query: request.query,
        ...(request.maxResults === undefined ? {} : { maxResults: request.maxResults }),
        signal,
        env: process.env,
        fetchImpl: globalThis.fetch,
        // Engine id and reason only: the query text is never logged.
        onSkip: (engine, reason) => ctx.logger?.warn(`vllmc search: ${engine} skipped (${reason}), trying the next engine`),
      }),
  }
  const dispose = ctx.web.registerSearchProvider(provider)
  ctx.effect(() => () => dispose())
  ctx.logger?.info(
    `vllmc search provider registered as "${PROVIDER_ID}": ${settings.engines.map((entry) => entry.engine).join(' > ')} ` +
      '(queries are tried in that order; each attempt goes to one engine and never to DeepSeek)',
  )
}
