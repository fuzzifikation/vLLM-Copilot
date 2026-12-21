<!-- updatePage: 1.40.12 -->

# What's new in vLLM-Copilot 1.40.12

This notice comes from the **vLLM-Copilot** extension, version **1.40.12**, installed in this editor.

**Links inside the harness work now.** In the harness editor tab, a web or mail link you click opens your system browser or your mail program. That tab runs in a sandbox that grants no permission to raise a popup, so those clicks used to do nothing at all. A link in a scheme the editor will not open, `vscode://` for example, is now refused with a notice naming it, because one such link could navigate the tab away and leave a blank page behind. Running the harness in an Edge or Chrome app window, or in a browser? Links there already worked the browser's own way and still do, and nothing is refused in them.

## About the DeepSeek Harness

The optional DeepSeek Harness is in beta inside vLLM-Copilot. It runs the servers and models from this extension in its own editor view and reports completed requests into the same Dashboard totals. It needs no DeepSeek account or vendor login.

**New here?** Open a folder, open the DeepSeek Harness section under the V icon, and choose Install. Node.js, npm, and pnpm must be on PATH; the installer names any missing tool before downloading. The certified runtime is pinned in the extension and updated with it.

**Already installed?** The next start moves a running older runtime through a draining update and keeps your sessions and profile choices. The Install or Update row shows the installed and certified versions before anything downloads. If you pinned a version this build cannot load, Start names the mismatch and offers to clear the pin.

**Owned by the harness:** default model, title model and its output cap, subagent model selection, and Computer Use live in the harness UI. Leftover vLLM-Copilot keys for those switches do nothing. Harness prompt recording and session cleanup remain available from the V sidebar.

**No Copilot?** VSCodium and other compatible editors can run the same extension and harness from Open VSX. Your model servers still do the work. With only your configured models, this extension sends no prompt to GitHub or DeepSeek.

Each editor edition installs its own harness home inside that edition's vLLM-Copilot storage. VS Code, VS Code Insiders, and VSCodium therefore update and keep their sessions separately. Setup, settings, and privacy details: [README](https://github.com/fuzzifikation/vLLM-Copilot#deepseek-harness) and [harness guide](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/harness-ui.md).
