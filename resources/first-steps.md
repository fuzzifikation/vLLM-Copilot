# First Steps with the DeepSeek Harness

The harness runs the models you configured in this extension, in its own tab, on your own servers. It is plain upstream DeepSeek Harness: never forked, never patched, and installed into vLLM-Copilot's own folder.

## Start it and stop it

The V sidebar holds every control: **Open Harness**, **Start**, **Stop**, and **Restart**, which drains in-flight requests instead of cutting them. The `DSH` item on the status bar reaches a harness view from anywhere in the window. **Install or Update…** shows the installed and certified versions before it downloads anything, and **Repair** rebuilds the runtime while keeping your sessions and profile choices.

## What leaves your machine

Requests go to the servers you added in this extension's settings, and to two more places named here. There is no DeepSeek account, no vendor key, and no telemetry in the profile vLLM-Copilot composes: the thirteen upstream rows that would report to DeepSeek, export traces, or upload transcripts are switched off in the composed profile, and nothing in this extension turns one back on. Two doors stay open by design. `web_fetch` fetches what the model asks for: the model picks a URL and the request leaves from this machine, so your IP and your network position travel with it, and that has nothing to do with your model server. A search provider plugin you install sends your query to that vendor under that vendor's terms, which the section on web search repeats below. Prompt recording is opt-in and writes only into this workspace. Plugins you install are the exception, and they are your decision: a plugin can hold its own keys and open its own connections, and it does not read vLLM-Copilot's settings.

The **Privacy** section at the bottom of the V sidebar checks the settings that are not ours: the VS Code and Copilot flags that can move chat content off this machine, the recording and logging state, every data location under **Where My Data Lives…**, and the cleanup commands. It reads those live and it writes none of them. It does not restate the switched-off rows above.

## Get a plugin market first

Plugins are how the harness gains capabilities, and a fresh install has no way to look for one. The **Add plugin** field on the Plugins page is not a search box: it installs whatever the name you type resolves to, so typing a topic word offers you an unrelated package and refuses it. Install a directory once, and everything after that is browsing and clicking.

**Recommended: `dshmarket`.** Type `dshmarket` into **Plugins → Add plugin** and switch it on. It adds a market tab to the harness where you search a curated community catalog, read ratings and comments, open a plugin's page, and install with one click, in eight languages. Update channels, per-plugin versions, and rollback are in the same tab, and it refuses to leave the curated catalog: an arbitrary name typed into its own search box will not install. It is third-party rather than official, so know what you are taking with it: MIT-licensed, maintained by one author who accepts no pull requests, it sends a usage ping to `t.dshmarket.com`, it reads its catalog and plugin READMEs from GitHub and npm on open, and its UI carries paid placements for API resellers. Choosing the trade is yours; vLLM-Copilot installs nothing on your behalf and starts nothing.

**Alternative: DSH's own Discover tab.** In the same **Plugins** page, switch on the official optional bundle **Custom plugin indexes**. It ships off and asks no network question until you add a source. Open **Plugins → Discover**, use **Add index source**, and paste a catalog address **including the `https://`**, because a source without a scheme is refused. The community catalog publishes one at [https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json](https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json); that is a curated third-party list, and vLLM-Copilot does not vet its entries. The same index feeds the `plugin_market` agent tool, so your agent can search it too.

## Add a web search provider

Web search is the capability most people reach for first, and a fresh install has none of it. A search does not go to your model server; it goes to a search company under that company's terms, so vLLM-Copilot registers no search backend, sends no query anywhere, and answers `web_search` by telling the model the truth and pointing at this page. Installing a provider is what changes that, and nothing in vLLM-Copilot has to change with it.

With a market installed, search the catalog for `search`, install a provider, and give it the account or key it asks for. vLLM-Copilot's placeholder provider steps aside the moment yours registers, with no restart and no setting to change, and your provider's answer arrives instead. Remove the provider and the guidance answer returns. To keep `web_search` away from the model entirely instead of getting instructions back, start the harness from an environment where `VLLMC_WEB_SEARCH=hide` is set.

Pick an engine inside the provider you install with your eyes open. Free search plugins read results pages rather than an API, which is exactly why vLLM-Copilot stopped building one, and a "free" tier is often somebody else's shared quota: a public metasearch instance that a stranger pays for, or a rate limit measured per IP address. Engines that bill per search are worth their price when you want answers that do not rot, and a provider that asks for your own key at least spends your quota rather than a crowd's.

## Give the harness a voice

**Set Harness Personality…** picks one session-wide voice for the harness: the untouched upstream prompt, one of four bundled voices, or your own template files. It applies across every provider in the harness, including Copilot and BYOK models, and it stays separate from Copilot's per-model presets.

## Where the numbers and the logs are

Completed harness turns land in the same Dashboard totals as Copilot's. **Show Logs** and **Show Status** answer "what just happened", and **Report an Issue** opens this extension's tracker. Since the harness itself is unmodified upstream, a bug inside dsh gets filed upstream rather than patched here.
