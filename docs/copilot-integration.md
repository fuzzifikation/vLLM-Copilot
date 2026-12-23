# Copilot Integration Reference

Current contract between GitHub Copilot and this extension's language model provider. Implementation details live in the code and its tests; git history holds the dated investigations that established them.

## Request path

Copilot calls VllmChatModelProvider in the editor or through the Agent Host BYOK bridge. The provider reads the registry, builds a neutral request through the core, streams it to the selected backend, and translates the result back into Copilot response parts. The harness reaches the same core through its own adapter; neither interface imports the other.

## What the provider receives

- Messages assembled by the caller, including text, images, tool calls, tool results, and thinking parts when the host includes them.
- Available tools in options.tools and the tool mode in options.toolMode.
- Values from this extension's own picker schema in options.modelConfiguration.
- Caller model options such as correlation identifiers. Output length is controlled by the configured model and the Output Length pick, not by a Copilot output cap.

## What the provider declares

| Field | Use |
|---|---|
| maxInputTokens | Prompt budget after reserving the advertised output budget. |
| maxOutputTokens | Advertised output budget and context reservation. |
| family | Prompt routing hint. Presets or Hugging Face metadata supply it when available. |
| capabilities.toolCalling | Enables tool and agent use. |
| capabilities.imageInput | Allows image input. |
| configurationSchema | Model Mode and Output Length controls where the host renders provider metadata. |
| statusIcon, detail, tooltip | Provider-owned row presentation where supported. The Agent Host bridge currently drops some of these fields; see the known upstream limits in the README and Agents window guide. |

## Picker configuration

The picker renders two supported groups: navigation for model mode and tokens for output length. Each group uses only its first matching enum, so the extension publishes at most one property in each.

Reasoning rungs use the standard effort tokens. Behavior modes keep authored names, optionally mapped from an effort token through copilotHarnessMapping. The current mode definitions win over stale metadata carried by an older chat. The request builder resolves the selected mode once and merges its parameters over model defaults.

Historical thinking is forwarded when the host supplies thinking parts. Older Local sessions may arrive with only visible assistant text; the extension does not keep a private transcript to reconstruct discarded reasoning. The harness owns its own transcript and handles reasoning replay independently.

## Token accounting

provideTokenCount is a local character estimate. It performs no tokenizer network call so Copilot's repeated preflight checks stay fast. After a completed request, authoritative server usage is reported with LanguageModelDataPart and the MIME type usage, using snake_case fields including prompt_tokens_details. When the server supplies reasoning tokens, completion_tokens_details carries that breakdown too. The dashboard records the same sanitized usage.

## Internal editor facts used by cleanup

Clean Copilot Sessions reads internal editor and Copilot storage and is maintained against current VS Code releases, not a public storage API.

- Workspace session indexes live in each workspace's state.vscdb under chat.ChatSessionStore.index.
- Conversation text and its full-text index live in Copilot's global session-store.db. The catalog has sessions, turns, session_files, session_refs, checkpoints, and the search_index FTS table.
- The catalog declares no enforced foreign keys and search_index has no triggers. Cleanup therefore deletes every child row explicitly, rebuilds the FTS index in the same transaction, then attempts VACUUM and a truncating WAL checkpoint. Maintenance can retry index rebuild and compaction without deleting conversations.
- Workspace selection resolves workspace.json through workspace storage ids to catalog session cwd values. Global and unattributed sessions use separate picker scopes. Unresolvable roots and unmatched catalog paths are disclosed rather than guessed.
- Copilot's own clear commands are workspace-bound or have a different memory scope, which is why cleanup implements scoped deletion itself.

These facts must be reverified against the supported VS Code and Copilot versions when session cleanup changes. Upstream status is tracked in the README rather than frozen here.

## Maintenance rules

- Use core request assembly and transport for both interfaces.
- Report usage with the MIME type usage part, never application/json.
- Treat configurationSchema and modelConfiguration as runtime-supported fields absent from stable type declarations. Access them at the host boundary and keep the core editor-free.
- Do not add extension-side transcript caching to compensate for host behavior. Keep the provider stateless beyond configuration, discovery, and picker selection caches.
