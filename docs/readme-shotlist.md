# README shot list

The [README](../README.md) is the overview and quick start. Four product frames belong there, each beside the claim it illustrates. The [manual](manual.md) owns the detailed views. Until a PNG exists, the README shows a visible **Screenshot placeholder** in its place. The manual keeps its commented slots so neither page shows a broken image.

Save each capture under the filename in the table. In the README, replace the matching placeholder with a centered `<img>` block (or Markdown image) and the alt text from the Frame column. In the manual, uncomment the matching `SHOT` block. The README should use absolute `raw/main` image URLs so the Marketplace page can resolve them; an uncommitted local PNG only appears there after it reaches `main`. The manual uses paths relative to `docs/`, such as `images/Model-Settings.png`.

| Shot | Priority | Save as | Put it in | Frame |
|---|:---:|---|---|---|
| s4 | P1 | `docs/images/picker-agent-host.png` | README, under **GitHub Copilot and the Agents window** | The current Copilot agent-host picker, open on the **vLLM-Copilot** provider tab. Show at least three models from configured servers, and include the chat input's model chip below. A mapped reasoning-effort label is useful if VS Code shows one. Do not stage Output Length: the agent host hides it ([#340138](https://github.com/microsoft/vscode/issues/340138)). |
| s1 | P1 | `docs/images/harness-tab.png` | README, under **DeepSeek Harness** | The editor area with one **DSH** tab open: its left rail, a session header, and one short exchange. Ask something about vLLM-Copilot so the visible answer concerns the product, and publish only chat text you wrote for the capture. |
| s3 | P2 | `docs/images/Dashboard-sidebar.png` | README, under **Dashboard, usage, and settings**; also the manual's **Observability & cost** section | The **VLLM** sidebar with **Dashboard** expanded. Open one server to its version, context window, KV cache, throughput, and status rows. Show **Last Request** with token counts, TTFT, queue time, and generation time. Include **Token Usage and Cost** at the bottom with one priced model line. |
| s7 | P2 | `docs/images/Privacy-sidebar.png` | README, under **Privacy**; the manual's **Privacy** section already has the same slot | Expand **Privacy** at the bottom of the **VLLM** sidebar. Show the **Editor Egress Flags** status, prompt-recording status, cleanup commands, and local-data tools. Keep the actual status text, including VS Code's own telemetry clause if it appears. One clean sidebar frame is enough for both pages. |
| s2 | P1 | `docs/images/Model-Settings.png` | Manual only, under **Model Settings and the model picker** | The **Model Settings** view with one model selected. Keep the section list visible: General, Token Budget, Capabilities, Request Params, Transport, Model Modes, and System Prompt. Expand at least two modes. |
| s6 | P3 | `docs/images/first-steps.png` | Manual only, under **DeepSeek Harness → Install and first run** | The harness **First Steps** page scrolled to **What leaves your machine**. Use a workspace without private paths or project names in view. |
| s5 | P3 | `docs/images/Agents-Window.png` | The existing active image in [the Agents window guide](agents-window.md) | Refresh only when updating that guide: the picker inside the **Agents window**, with models from more than one configured server. It is separate from the README's s4 frame. |

## Capture notes

- The UI reference is a maximized 2880 px wide window, so VS Code renders large. Crop to the named region, keep the controls legible at the Markdown display widths (720 px for s4, 780 px for s1, 440 px for s3, 460 px for s7), and avoid publishing uncropped 2671 px images that arrive blurry on the Marketplace page.
- Redact server display names and URLs, OpenRouter credit balances, account names, home paths, session titles, unrelated tabs or workspace files, and any chat text that is not yours to publish. Use flat bars the height of the text they cover, or choose neutral fixture names before capturing.
- Never place real API keys, tokens, or credentials on screen, even if a field masks them. Prefer a clean profile with sample data over heavy post-processing.
- Do not reuse a filename for a different view. If a capture changes what the frame shows, update its `alt` text in the same edit.

## Removed frames

The old README, manual, and overview captures were deleted. They showed superseded views, including the Local session target with hand-drawn circles, the former Server Settings name, and a dashboard without the priced usage row. `logo.png` is the brand asset, and `Agents-Window.png` remains active in [the Agents window guide](agents-window.md) until s5 replaces it.
