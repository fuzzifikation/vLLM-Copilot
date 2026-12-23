# Harness vendor egress: approved direction against the current baseline

**Design note, 2026-12-22. The direction is approved; nothing described here is built.** It records the posture in [harness.md](harness.md) rulings 24 and 25, the measurements behind it, the current behavior that an implementation would start from, and the points still unresolved. Law lives in `harness.md`; this file is the reasoning, so a future session can disagree with the case rather than re-derive it.

The question this answers: a user who chooses DeepSeek's account or a paid search engine should be able to use it, while an accidental upstream addition must not enable a vendor path nobody approved. The current overlay already keeps a fixed set of DeepSeek and telemetry rows off. Separately, our own `web_search` is live by default and sends queries to third-party engines when the model calls it. The approved target replaces the fixed list with named capability gates; it does not yet exist in code or UI.

## Current baseline: a known-row deny list

`PRIVACY_ROWS` in `dsh/shared/overlay.mjs` contains eleven row ids, and `DEPENDENT_ROWS` contains two UI rows: the account settings page and the account notifications client that injects it. The compose forces all thirteen off. The fresh upstream web composition on the certified `0.3.0-rc.4` runtime has 232 rows; our bundle subsequently inserts five of its own.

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

### What ships today

- `web-search-vllmc` is always mounted and registers provider `vllmc` with `available() = true` and `ready() = true`. There is no off switch in the plugin, environment, or VS Code settings.
- Configuration is environment-only. `VLLMC_SEARCH_ENGINE` names an ordered subset; `VLLMC_SEARCH_SEARXNG_URL` configures self-hosted SearXNG; prefixed or bare Brave and Tavily keys put those engines into the automatic chain; `VLLMC_SEARCH_TIMEOUT_MS` sets a per-attempt timeout.
- With nothing set, automatic order is DuckDuckGo, then Bing RSS. Ambient Brave or Tavily keys move ahead of that floor automatically. A named list that matches no configured engine falls back to the full configured chain rather than disabling search.
- One call can try several engines. The first engine with at least one source answers; transport failure, refusal, a bot challenge, an unparseable response, or an empty answer tries the next engine. Only a single named, configured engine keeps the provider to that engine.
- Normal provider logs carry engine names and reasons without the query. A DuckDuckGo challenge produces an error containing a results URL with the query; the model receives that as a tool result.
- `web_fetch` is independent. Local HTTP fetch is enabled and selected today, and fetches URLs the model supplies. It is outside the proposed search selector.

The environment is inherited when the harness child starts. Editing it requires a new editor launch or at least a newly spawned harness; the parent cannot mutate a running child's environment.

### The approved direction is unbuilt

The approved surface described one `vllm-copilot.harness.webSearch` choice with `auto`, `brave`, `tavily`, and `off`, plus a search API key. These keys do not exist in the extension manifest or bridge settings. These are requirements, not shipped semantics:

- `auto` must decide what happens to ambient keys. Passing no engine list through keeps today's automatic inclusion of ambient Brave or Tavily; a clean "default only" choice must emit a restrictive engine list or the child environment must omit those variables.
- A named keyed engine removes the keyless floor because `VLLMC_SEARCH_ENGINE` names only that configured engine. The existing plugin supports this part. One generic key is unsafe if switching vendor reuses the previous vendor's token; separate credentials or clearing on switch are unresolved.
- `off` needs new plugin code that registers no provider. Merely relying on the unbuilt setting is not enough.
- The proposed unmount has a known UX cost under the current DSH seam. Provider-selection failure counts as ready, so `web_search` remains registered and offered to the model in every preset carrying `tool-web`; it then fails every call. The earlier suggestion that chat removes it while other presets keep it is not supported by the rc4 code. Hiding the dead tool everywhere is an open design requirement.
- `web_fetch` stays live unless separately changed. Enabling the native `web-deepseek-api` row would register a paid Fetch provider too, so it cannot be treated as a search-only opt-in.

### Where a key would live

The bridge's child-environment callback in `bridge.ts` runs at spawn and currently returns editor URL and token. Injecting search settings there would avoid an OS-wide variable but still requires a drained harness restart when the setting changes; it does not hot-apply like a native DSH setting. The child's tools and shells inherit the value and can print it.

VS Code settings are plaintext and may sync. The shipped documentation rejected a search key setting for those reasons, and there is no existing redaction rail for these names. Adopting the setting reverses that tradeoff explicitly. It must not be described as having no leak or no restart.

## DeepSeek-backed search is not a key-only category

Both native consumers are currently disabled, and both inject `deepseek-auth`, which is also disabled.

- `web-search-deepseek` is native Messages search. It incurs a full auxiliary model turn in latency and tokens. On a `deepseek-account` conversation it can use the account credential; every other route, including our `vllmc`, uses the API key referenced by `apiKeyEnv`, default `DEEPSEEK_API_KEY`. Because the account model row is held, this provider cannot use the account sign-in in our current composition.
- `web-deepseek-api` registers both `deepseek-search-api` and `deepseek-fetch-api`. It bills retrieval separately and can use a key or the signed-in account depending on billing and route. By default it also sends the latest human prompt, cut to 128 characters, as `ori_question` alongside the search query.

DSH's own **Web search and fetch** settings page is composed and enabled. Provider selection is not registration order: an explicitly configured `web.searchProvider` wins; otherwise a `vllmc` conversation prefers a usable `deepseek-search-api`; otherwise exactly one usable provider wins and several are ambiguous. Mounting native providers beside our always-available provider would therefore bypass our choice or turn the native picker into a second governor. Choosing one owner, and deciding whether DeepSeek search is in scope at all, is open.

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

The live-network measurements were taken on this machine 2026-12-22; the composition and source facts were rechecked against the certified rc4 pin the same day.

| Fact | Evidence |
| --- | --- |
| Fresh upstream web composition has 232 rows; the overlay forces 11 privacy rows and one dependent off | Scratch `--from-default-profile web --dump-config` and current `buildOverlay` source |
| DuckDuckGo's keyless endpoint challenges this IP after 3 passes; retries at +10 s, +90 s, +180 s, and +300 s returned 202 | Live cascade, same user agent and URL; recovery has a measured 300 s floor and no measured ceiling |
| Neither the 200 nor 202 response sets a cookie | No `Set-Cookie` on captured responses, so a human's solved challenge cannot be replayed |
| Bing answers the same keyless query in 429 ms | Live cascade; it is the fallback, not the primary default |
| A later patch entry for the same id replaces the earlier one on `disabled` as on config | Three synthetic variants through `--dump-config`; the generated fence is appended last |
| The `web` composition contains one literal vendor OTLP URL; other endpoints are assembled in code | Full dump inspection; a host scan is therefore not an inventory of enabled vendors |
| `web-search-deepseek` defaults `apiKeyEnv` to `DEEPSEEK_API_KEY` but supports account authentication on the account route | `dsh-web-search-deepseek` config and provider source |
| `web-deepseek-api` registers both Search and Fetch, supports account and API-key billing, and sends `ori_question` by default | `dsh-web-deepseek-api` provider source and package README |
| DSH selects among multiple search providers explicitly and prefers `deepseek-search-api` for non-DeepSeek model routes | `dsh-web` selection source in the certified runtime |
| Brave's Search API is prepaid credits with an advertised free monthly allowance and answers from its own index | [brave.com/search/api](https://brave.com/search/api/), vendor claim, quoted as such |

## What implementation would have to finish

- Closed-world classification and a blocking test for an unknown row; the existing named-row drift warning is not that enforcement.
- One owner for search selection, with no second provider picker silently overriding the VS Code choice.
- Engine-specific credential handling, explicit ambient-variable precedence, restart behavior, and a secret-disclosure decision for plaintext settings and inherited child environments.
- A real off state that also prevents advertising a guaranteed-failing tool across every preset.
- A decision on native DeepSeek search and account billing, including whether Fetch is enabled with Search and how `ori_question` is disclosed.
- Exact verification positions for each group. Current gate: `test/harness/webSearchProvider.test.js` pins cascade parsing, ordering, abort, and successful-log privacy offline; it has no off or zero-socket case because no off exists. Bridge tests cover known-row drift, not additions. The live bridge rail's minimum disabled-row count is weaker than an exact set assertion.

## Open questions

1. **Tool visibility after unmount is answered.** With rc4 selection failure ready and tool registration independent of availability, an unmounted provider leaves `web_search` advertised and doomed in presets that carry `tool-web`. How to hide it everywhere is still open.
2. **Provider collision is answered.** Selection is explicit and route-preferenced, not registration order. Whether to mount native providers alongside ours remains open and probably should be "no" unless ours stops owning selection.
3. Does an account-bound subscription expose its models through any endpoint a platform key can also call? If yes, the registry route absorbs it and vendor-direct models stay dead. If no, that ruling needs its own argument.
4. Voice: optional bundles can default to cloud services. Their rows are outside the fresh certified profile; classifying user-installed plugins remains a boundary decision, not a row already gated by the thirteen.
