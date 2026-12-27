# Harness vendor egress: approved direction against the current baseline

**Design note 2026-12-22, reopened and settled 2026-12-23. The group-gate direction below is approved and unbuilt; the search half of it was decided differently and stands as [harness.md](harness.md) surface law 11.** It records the posture in rulings 24 and 25, the measurements behind it, the behavior an implementation would start from, and the points still unresolved. Law lives in `harness.md`; this file is the reasoning and the evidence, so a future session can disagree with the case rather than re-derive it.

The question this answers: a user who chooses DeepSeek's account or a paid search engine should be able to use it, while an accidental upstream addition must not enable a vendor path nobody approved. The current overlay already keeps a fixed set of DeepSeek and telemetry rows off. Separately, our `web_search` now registers no backend and sends nothing; it ran a keyless third-party chain when this note was written, and § Web search keeps what we measured about it and § Engine audit why it went. The approved target replaces the fixed list with named capability gates; it does not yet exist in code or UI.

## Current baseline: a known-row deny list

`PRIVACY_ROWS` in `dsh/shared/overlay.mjs` contains eleven row ids, and `DEPENDENT_ROWS` contains two UI rows: the account settings page and the account notifications client that injects it. The compose forces all thirteen off. The fresh upstream web composition on the certified `0.4.0-rc.1` runtime has 239 rows: three workflow rows went and ten arrived (`auxiliary-model` and its four task slots, `client-commands`, `input-trigger`, `session-environment`, `session-search-sqlite`, `ui-code-viewer`), and none of the arrivals reaches a vendor - the thirteen fence rows still compose and still force off (re-measured 2026-12-27 against the 232 rows of `0.3.0-rc.4`/`0.3.0-rc.5`, whose row sets were identical). Our bundle subsequently inserts five of its own.

The deny list answers the question "which rows did we think of?" When upstream renames a row, the absent id is reported as drift. When upstream adds a row, the list does not know it. The proposed group table is meant to close the second gap.

## The mechanism: group the known rows, classify the whole composition

Each vendor capability becomes a named group with an explicit row set and destination list. Enabling a group unlocks exactly its rows. Exhaust belongs to no group.

The arithmetic previously written as `disable = PRIVACY_ROWS − groups(unlocked)` is not sufficient by itself. It subtracts from known sensitive rows, so a new upstream id absent from both sides remains enabled. Default-deny requires a closed-world check over the complete certified composition:

1. Every row is classified as core, exhaust, gated by a named group, or deliberately always enabled.
2. A row that fits none of those classes blocks certification or composition and is named in the failure. Disabling it is an alternative only if DSH tolerates that without breaking dependencies.
3. A synthetic unknown row must prove the behavior in a rail: refuse, or compose disabled, without anyone editing a deny list.

That check is the enforcement. A log warning about an unruled addition is disclosure, not default-deny. The group table is still the right shape for consent, and its rows and destinations remain curated by reading upstream source on every pin change. `--dump-config` prints a mounted row whether or not it is disabled, so rails assert the composed `disabled` value, never mere presence.

Two honesty limits remain. Destinations are hand-written because upstream assembles endpoints inside code. And a closed-world rule governs the certified composition; rows added by arbitrary user-installed plugins need an explicit trust boundary or they will either remain outside the guarantee or block startup until classified.

## Doors and exhaust

| Row | What it sends | Approved opt-in |
| --- | --- | --- |
| `session-log-deepseek` | session transcripts | never |
| `plugin-package-inventory-deepseek` | installed-plugin inventory | never |
| `session-telemetry-otel`, `desktop-product-telemetry` | OTLP logs; the default session exporter targets `dsh-otel-collector.deepseeksvc.com` | never |

That exclusion is what keeps an optional account or search choice from becoming an upload switch.

A door is different: it unlocks on request, and the group enumerates its rows. The account, auth, native search, and optional voice rows are candidates. They are not all one credential category, as the next sections show.

## Web search

### What used to ship (deleted 2026-12-23)

`dsh/plugin/search-engines.js` and the chain behind it were deleted on 2026-12-23. `dsh/plugin/search.js` is the arbiter that replaced it: it registers provider `vllmc-none`, sends no query, answers with guidance text pointing at this extension's First Steps page, yields the moment any other provider registers, and hides the tool under `VLLMC_WEB_SEARCH=hide`. Law 11 of `harness.md` owns that decision. What follows describes the machine that stood there, because the measurements in this file are the evidence against it.

- `web-search-vllmc` was always mounted and registered provider `vllmc` with `available() = true` and `ready() = true`. There was no off switch in the plugin, the environment, or VS Code settings.
- Configuration was environment-only. `VLLMC_SEARCH_ENGINE` named an ordered subset; `VLLMC_SEARCH_SEARXNG_URL` configured self-hosted SearXNG; prefixed or bare Brave and Tavily keys put those engines into the automatic chain; `VLLMC_SEARCH_TIMEOUT_MS` set a per-attempt timeout. Nothing reads any of these variables now.
- With nothing set, the automatic order was DuckDuckGo, then Bing RSS. Ambient Brave or Tavily keys moved ahead of that floor automatically. A named list that matched no configured engine fell back to the full configured chain rather than disabling search, so no environment value disabled it.
- One call could try several engines. The first engine with at least one source answered; transport failure, refusal, a bot challenge, an unparseable response, or an empty answer tried the next engine. Only a single named, configured engine kept the provider to that engine.
- Normal provider logs carried engine names and reasons without the query. A DuckDuckGo challenge produced an error containing a results URL with the query; the model received that as a tool result.
- `web_fetch` is independent and unchanged. Local HTTP fetch is enabled and selected today, and fetches URLs the model supplies.

The environment is inherited when the harness child starts, which is also how `VLLMC_WEB_SEARCH` reaches the arbiter today: the supervisor spreads the extension host's own `process.env` into the child (`supervisor.ts:647`). Only a new editor launch changes the value, because a Stop and Start spawns from the same inherited environment; the parent cannot mutate a running child's environment.

### SearXNG is a key vault

SearXNG does not remove the key from upstream, it moves the key off every client onto one operator file. Its [engine docs](https://docs.searxng.org/dev/engines/online/brave.html) show both classes side by side with one vendor: `brave` scrapes Brave's web interface and needs nothing, while `braveapi` calls the official API and has `api_key` as a mandatory setting in `settings.yml`. `exaapi`, `parallelapi`, Kagi and Jina are the same shape. The scraping class is keyless because the instance makes the same bargain our deleted Bing path made, with maintained parsers, cookie handling, a limiter, and the terms-of-service exposure landing on that box's operator instead of in this product's default.

Vaulting is what matters for a team deployment. One Brave key in one root-owned file, and every client of that instance authenticates to nothing: no key enters a `settings.json`, so nothing syncs, nothing rides the harness child environment, and no shell the agent runs can print it. It answers the disclosure question in "Where a key would live" by removing the question rather than by winning the tradeoff, and it collapses N teammates' free tiers and cards into one budget the operator can watch.

What it does not give, and this is the reason a team may still want a route of its own: SearXNG has no accounts and no per-user ledger, its limiter counts by IP and fingerprint, so a shared instance cannot attribute a search to a person or price it to one. It also returns a deduplicated average of its engines rather than a purpose-built machine-readable payload.

Neither of those is a reason to write a metasearch engine: that is hundreds of engine modules breaking monthly against hostile front ends, maintained by other people for free. If per-user attribution is worth money, the shape worth building is the thin one the vault refuses to be, one route, one keyed upstream, metered by tokens that already exist. That is a decision for `unifiedmixers/gateway` and its scope law, which says model traffic, not for this repo.

Until the deletion the plugin read `VLLMC_SEARCH_SEARXNG_URL`, validated it as http(s), sent `format=json`, and ordered that engine first (`search-engines.js:114`, `:156`), so one container with `braveapi` and `format: json` enabled was the whole setup, and the gap that bit users was the 403 from a public instance, whose real cause is that JSON is disabled by default there: the old failure text (`search-engines.js:526`) named the variables and not the fix. That route is closed; a self-hosted metasearch answer is now whatever a provider plugin the user installs supports, and the vault shape above is why that stays a sane deployment.

**Public instances are measured out, 2026-12-23, so this does not get proposed again.** Three hosts from [searx.space](https://searx.space/) (76 online), one benign query each against `/search?format=json`: `searx.ononoki.org` answered 403, `searx.ro` answered 403, and `search.chocolatemoo53.com` answered HTTP 200 with a bot-check page offering hCaptcha, a slider and a tile puzzle. The same directory prints how many engines each instance actually answers with, and the numbers are 1 to 4, with names like `bing`, `duckduckgo`, `fynd`, `mwmbl` and `yacy`: the public fleet is not an alternative to the scraping this file documents the deletion of, it is that scraping performed by a volunteer on a Hetzner, Oracle or LeaseWeb address that the upstream engines already distrust, now with a captcha in front. The 2026-12-10 refusal to launder a DuckDuckGo challenge applies one layer up without amendment: a product default that needs a human to solve a puzzle is not a default. Public instances remain something a user may point a provider plugin at knowingly, and our docs must not send anyone there.

### Engine audit, 2026-12-23: two of the five shipped defaults were not products

The selector approved on 2026-12-22 was written before anyone checked whether the engines it named are things a user may legitimately buy. They mostly are not. No selector was ever built: the audit is part of why ruling 11 deleted our search instead of re-defaulting it.

| Engine | What `search-engines.js` called | Legitimate product? |
| --- | --- | --- |
| Brave | `https://api.search.brave.com` | Yes. Official Search API, own index, $5 per 1,000 with a monthly free credit, an LLM Context endpoint, and an official MCP server. [Vendor page](https://brave.com/search/api/), read 2026-12-23 |
| Tavily | `https://api.tavily.com` | Yes. Official API built for agents, 1,000 free credits a month with no card, roughly $7.50 to $8 per 1,000 after that |
| SearXNG | the user's own instance | Yes, with a documented catch. The JSON API is official, but `format` must be enabled in `settings.yml`, and the docs warn that "many public instances have these formats disabled", returning 403 ([Search API](https://docs.searxng.org/dev/search_api.html)) |
| DuckDuckGo | POST to `https://html.duckduckgo.com/html/` with a browser `User-Agent`, parsing the returned HTML by hand and unwrapping `//duckduckgo.com/l/?uddg=` redirect links | No. There is no DuckDuckGo web-search API. This is the human results page, scraped |
| Bing | `https://www.bing.com/search?q=…&format=rss` with a browser `User-Agent` | No. An undocumented parameter on the consumer search host, and its response body carries a notice that forbids exactly what we do with it. Verbatim below |

Corroboration from outside our own reading. Microsoft's Bing Search API documentation now lives under [previous-versions](https://learn.microsoft.com/en-us/previous-versions/bing/search-apis/bing-web-search/overview), last updated 2025-05-07. Brave's vendor page states that "Microsoft retired the Bing Search APIs", that Google closed its Custom Search API to new customers, and that both are now "taking action against scrapers": vendor marketing from a competitor of nothing here, but the archived Microsoft docs agree with the first half of it. During this audit, `https://duckduckgo.com/api` returned HTTP 202 with a search-results page instead of documentation, the same challenge code our own engine treats as a refusal.

What "typical" looks like in 2026. A December 2026 comparison of eleven agent search APIs lists Brave (top pick), Exa, TinySearch, Tavily, Parallel, Perplexity, Linkup, Firecrawl, Cloro, Serper and SerpApi ([Devshot](https://devshot.co/reviews/best-search-apis-for-ai-agents)). DuckDuckGo and Bing do not appear, because neither sells one. Read that page with its discount: it is a newsletter with affiliate placements, and Brave's own page cites the same site for its first-place ranking. The composition of the list still settles the question this audit asked.

One ecosystem note, because it removes a false constraint: the harness vendor is no guide here. DSH shipped Exa and Perplexity search packages and removed both, leaving its own Search API, so the certified composition contains no third-party search provider at all and there is no in-ecosystem norm to copy.

**What this file recommended on 2026-12-23, superseded hours later by ruling 11.** The recommendation was: sell keys, not scraping; delete the Bing engine outright; move DuckDuckGo out of every automatic chain and leave it env-only for the user who names it knowingly; make `off` the default so nothing leaves the machine until someone chooses an engine; document Brave as the recommended choice and Tavily as the friendlier free signup; keep SearXNG as the self-hosted answer with the `format: json` requirement stated where users will read it; and hold Exa, Serper, Parallel and the rest off until a user asks, because every extra engine is another plaintext key in settings and another paragraph nobody reads. The owner took the harder half: no engine ships at all, so no key, no floor, and no vendor named in a product surface.

**The alternative the owner was offered, and its minimum price (also superseded).** Keyless defaults could have stayed, and the realistic downside is service, not court: a residential or corporate-egress IP gets bot-walled, the user's search dies with an error we cannot reproduce from ours, and support inherits it. That is survivable. What was not optional, if keyless had stayed, was the three things that make it a disclosed choice rather than a silent one: `off` that actually unregisters the tool (§ The search slice was cancelled), the two third parties named in the **Privacy** sidebar and the install disclosure ruling 24 would have required of an engine that shipped, and docs that say "unofficial scraping of a consumer results page, it stops working without notice, a free Brave or Tavily key is the supported path". The `User-Agent` question stays open for whoever ships a keyless engine again: both old keyless requests identified as a browser, and if an honest agent gets challenged, that challenge is the vendor's answer to the question. Deciding that is a legal question and this document is not legal advice.

**One consequence of deleting Bing, stated before the fact.** Bing was the only keyless engine still answering: DuckDuckGo had been challenged on this machine for over five minutes on 2026-12-22 and never recovered, and the 2026-12-23 audit could not get a useful answer out of either. So "keep a keyless default" had stopped meaning "the chain keeps working" and meant "the default is the engine that just failed here". The measured facts pointed at keyed-only as the default, with the free tiers of a keyed provider as the on-ramp, and keyless surviving only as something a user names knowingly.

**The ruling that closed this section, 2026-12-23: neither option shipped.** The keyless engines and the automatic chain with them were deleted outright, no replacement floor took their place, and no vendor is named in a product surface: the user installs a provider plugin from a directory they add themselves (the First Steps page says how, and a fresh install ships no directory to browse) or goes without, and the extension sends no query either way. Ruling 11 owns the decision; this section stays as the evidence for it.

### The approved selector was superseded

The 2026-12-22 direction was one `vllm-copilot.harness.webSearch` choice (`auto`, `brave`, `tavily`, `off`) plus a search API key. It was never built and will not be: no search lives in our product, so no key lives in our settings, and the vendor choice belongs to whichever provider plugin the user installs. Two facts from that design stay true, one plan is abandoned:

- `@deepseek-ai/dsh-tool-web` registers each tool from its own config (`search: true` registers `web_search`, `fetch: true` registers `web_fetch`, independently; `dsh-tool-web/README.md` config table), and `dsh-base/cordis.patch.yml` says out loud that products with a stricter network policy may override tool-web.
- Overriding that row was to have been the `off`, and the plan is abandoned for two reasons. Provider `ready()` is dsh-tool-web's own visibility gate, re-checked on `web/providers-changed`, so `VLLMC_WEB_SEARCH=hide` withholds the tool at runtime with no patch entry and no drained restart (ruling 11). And a later patch entry replaces a row's config map rather than merging it (measured, § Measurements), so an off entry would have had to restate `fetch: true` and `searchTimeoutMs: 60000` beside `search: false`, and a restated upstream default is exactly the copy that goes stale.
- DSH's readiness lie stays filed (harness-upstream-issues issue 7): a registered-but-unusable provider still leaves the tool offered and doomed. Our arbiter answers that moment with guidance instead of a bare code, and `hide` keeps the tool from being offered at all.
- `web_fetch` stays live and separate. Enabling the native `web-deepseek-api` row would register a paid Fetch provider too, so it cannot be treated as a search-only opt-in.

### Where a key would live (mooted)

No search key enters our settings, because no search lives in our product: ruling 11 deleted the machinery the 2026-12-23 plaintext-key ruling was written for, and no `vllm-copilot.harness.*` search key will be added. The one variable the plugin reads now, `VLLMC_WEB_SEARCH`, carries no secret; § What used to ship says how it reaches the child and what it takes to change it, and the child's tools and shells inherit it and can print it.

## DeepSeek-backed search is not a key-only category

Both native consumers are currently disabled, and both inject `deepseek-auth`, which is also disabled.

- `web-search-deepseek` is native Messages search. It incurs a full auxiliary model turn in latency and tokens. On a `deepseek-account` conversation it can use the account credential; every other route, including our `vllmc`, uses the API key referenced by `apiKeyEnv`, default `DEEPSEEK_API_KEY`. Because the account model row is held, this provider cannot use the account sign-in in our current composition.
- `web-deepseek-api` registers both `deepseek-search-api` and `deepseek-fetch-api`. It bills retrieval separately and can use a key or the signed-in account depending on billing and route. By default it also sends the latest human prompt, cut to 128 characters, as `ori_question` alongside the search query.

DSH's own **Web search and fetch** settings page is composed and enabled. Provider selection is not registration order: an explicitly configured `web.searchProvider` wins; otherwise a `vllmc` conversation prefers a usable `deepseek-search-api`; otherwise exactly one usable provider wins and several are ambiguous. A mounted native provider takes the whole slot, because the arbiter yields to it (`available()` flips), and DSH's picker then governs what the user's searches hit. Choosing one owner, and deciding whether DeepSeek search is in scope at all, is open.

The earlier claim that these rows drop out of the disabled set when a key exists is withdrawn. Ambient credential presence is not consent. `web-deepseek-api` also registers Fetch, not just Search. Any future group lists the exact rows it unlocks and requires an explicit user choice.

## DeepSeek models

A user with a DeepSeek platform API key already has DeepSeek models inside the pipeline, with no new permission and no harness code. `buildEndpoint` puts `v1/chat/completions` and `v1/models` beside the configured `serverUrl`; `https://api.deepseek.com` with a bearer header in `requestHeaders` is an ordinary OpenAI-compatible server. Picker, model modes, token budgets, usage, and harness routes apply. This is API-key billing, not a subscription account.

The wizard still has a rough edge: `detectServerType` expects backend metadata that a generic hosted vendor may omit, so Add Server can register the server and add no model. The user must currently hand-write a model entry including `contextWindow`. The transport working is not the same as onboarding working. Whether DeepSeek's `/v1/models` omits `max_model_len` is documented, not measured here.

## The proposed account door

Mounting `deepseek-account`, `deepseek-auth`, and `ui-settings-account` on request is approved direction, unbuilt. Sign-in would happen on DSH's own screen, and the credential belongs to DSH. The extension's key would gate composition, not hold the OAuth token.

Two properties belong in any eventual consent and manual. A disabled row means its code does not run; it does not mean an account token lacks the server-side grant. Enabling a door changes the row set, so it needs a re-compose and the existing drained restart. The row set is not approved yet: account credentials can authenticate native Search/Fetch APIs, and other account-related rows are already enabled in the baseline, so "account login" cannot honestly promise that search never uses the account unless native consumers stay unmounted and tested.

## Held open: vendor-direct account models

`llm-deepseek-account` composes a model provider DSH reaches without our adapter: no ledger entry, no model modes or context window of ours, and a second model registry in the picker. It stays disabled pending its own ruling. The registry route above serves platform keys, not subscription inference. Until this ruling changes, the account door must not be marketed as account-model access.

## Measurements behind this note

The live-network measurements were taken on this machine 2026-12-22; the composition and source facts were rechecked against the certified rc4 pin the same day, and again on 2026-12-23.

| Fact | Evidence |
| --- | --- |
| Fresh upstream web composition has 232 rows; the overlay forces 11 privacy rows and its two dependent rows off | Scratch `--from-default-profile web --dump-config` and current `buildOverlay` source |
| DuckDuckGo's keyless endpoint challenged this IP after 3 passes; retries at +10 s, +90 s, +180 s, and +300 s returned 202 | Live cascade, same user agent and URL; recovery had a measured 300 s floor and no measured ceiling |
| Neither the 200 nor 202 response set a cookie | No `Set-Cookie` on captured responses, so a human's solved challenge could not be replayed |
| Bing answered the same keyless query in 429 ms | Live cascade; it was the fallback, not the primary default |
| A later patch entry for the same id replaces the earlier one on `disabled` as on config | Three synthetic variants through `--dump-config`; the generated fence is appended last |
| The `web` composition contains one literal vendor OTLP URL; other endpoints are assembled in code | Full dump inspection; a host scan is therefore not an inventory of enabled vendors |
| `web-search-deepseek` defaults `apiKeyEnv` to `DEEPSEEK_API_KEY` but supports account authentication on the account route | `dsh-web-search-deepseek` config and provider source |
| `web-deepseek-api` registers both Search and Fetch, supports account and API-key billing, and sends `ori_question` by default | `dsh-web-deepseek-api` provider source and package README |
| DSH selects among multiple search providers explicitly and prefers `deepseek-search-api` for non-DeepSeek model routes | `dsh-web` selection source in the certified runtime |
| Brave's Search API is prepaid credits with an advertised free monthly allowance and answers from its own index | [brave.com/search/api](https://brave.com/search/api/), vendor claim, quoted as such |

## The search slice was cancelled

The slice ruled on 2026-12-23, hours before the deletion that superseded it, drafted four `vllm-copilot.harness.*` settings (a `webSearch` selector over `auto`, `firecrawl`, `brave`, `tavily`, `searxng` and `off`, plus plaintext `firecrawlApiKey`, `braveApiKey` and `tavilyApiKey`, plus a `searxngUrl`), a Firecrawl keyless floor replacing DuckDuckGo and Bing, one `bridge.ts` environment injection, and one `tool-web` patch entry. Ruling 11 cancelled all of it: no settings, no keys, no floor, no patch entry, and no product surface naming Firecrawl, Brave, Tavily or any other vendor. The research behind the cancelled floor (Firecrawl's keyless tier terms, its rate-limit and VPN caveats, and the unexercised `POST /v2/search` call that was to have been its first build step) dies with the slice, because nothing in it ships. What the slice's gates became instead: `test/harness/webSearchProvider.test.js` now pins the arbiter under a `fetch` tripwire, `configuration-reference.md`, the README and this file state the no-backend decision, and the `harness:boot-check` search proof asserts guidance on the wire and no request from the provider. The guidance path was verified live the same day on an installed working-tree build: `web_search` was offered to the model, answered with the guidance as a successful tool result, and opened no connection. That run also surfaced the renderer's unconditional cite line, filed upstream as entry 8 and answered in our own answer text.

## Still open, and not in this slice

- A community plugin's own HTTP client does not read our composition. `PRIVACY_ROWS` disables dsh's rows, and a plugin that holds a DeepSeek key can fetch `api.deepseek.com` regardless, so "this extension sends nothing to DeepSeek" is a claim about vLLM-Copilot and not about whatever the user installed beside it. Observed 2026-12-23 in `dsh-free-search`, whose auto chain includes DeepSeek engines when a key exists.
- Closed-world classification and a blocking test for an unknown row; the existing named-row drift warning is not that enforcement. That is the group-gates program, bigger than search.
- One owner for search selection. DSH's own Web search and fetch settings page is composed and enabled, and its picker can prefer a usable `deepseek-search-api` for a non-DeepSeek route. Both DeepSeek rows stay in `PRIVACY_ROWS`, so nothing can win today. A user-installed provider plugin is answered: the arbiter's `available()` yields the moment any other provider registers, so two usable providers never coexist (ruling 11). Whether a mounted native row should outrank that yielding, and whether to hide DSH's page, is a separate call.
- Native DeepSeek search and account billing: `web-deepseek-api` registers Fetch beside Search and sends the latest human prompt, cut to 128 characters, as `ori_question` by default. Not in scope, and it must not be marketed as a search-only opt-in.
- Verification strength for the group gates: bridge tests cover known-row drift, not additions, and the live bridge rail's minimum disabled-row count is weaker than an exact set assertion.

## Open questions

1. **Tool visibility is closed, by the runtime gate.** Provider `ready()` is `dsh-tool-web`'s visibility gate and it re-checks on `web/providers-changed`, so `VLLMC_WEB_SEARCH=hide` withholds `web_search` from model steps with no patch entry and no drained restart (ruling 11). `dsh-tool-web`'s own `search: false` config remains available as a row-level alternative; the composition patch drafted for it is abandoned (§ The approved selector was superseded).
2. **Provider collision is answered.** Selection is explicit and route-preferenced, not registration order, and the arbiter's `available()` keeps the usable set at one provider once anything else registers. Whether to mount native providers alongside ours remains open and probably should be "no" unless ours stops owning selection.
3. Does an account-bound subscription expose its models through any endpoint a platform key can also call? If yes, the registry route absorbs it and vendor-direct models stay dead. If no, that ruling needs its own argument.
4. Voice: optional bundles can default to cloud services. Their rows are outside the fresh certified profile; classifying user-installed plugins remains a boundary decision, not a row already gated by the thirteen.
