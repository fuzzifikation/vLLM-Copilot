<!-- updatePage: 1.40.11 -->

# What's new in vLLM-Copilot 1.40.11

This notice comes from the **vLLM-Copilot** extension, version **1.40.11**, installed in this editor.

**Updating the harness?** Earlier releases could leave a retired adapter bundle registered beside the current one. Version 1.40.11 removes that old bundle before installing the current adapter, so dsh 0.3 no longer rejects it as requiring an old dsh-llm version. Your sessions, settings, and other harness installations are left alone.

## DeepSeek Harness moves to 0.3

The optional DeepSeek Harness is now in beta inside vLLM-Copilot. It runs the servers and models from this extension in its own editor view and reports completed requests into the same Dashboard totals. It needs no DeepSeek account or vendor login.

**New here?** Open a folder, open the DeepSeek Harness section under the V icon, and choose Install. Node.js, npm, and pnpm must be on PATH; the installer names any missing tool before downloading. The certified runtime is pinned in the extension and updated with it.

**Already installed?** The next start moves a running older runtime through a draining update and keeps your sessions and profile choices. The Install or Update row shows the installed and certified versions before anything downloads. If you pinned a version this build cannot load, Start names the mismatch and offers to clear the pin.

**Now owned by the harness:** default model, title model and its output cap, subagent model selection, and Computer Use live in the harness UI. Leftover vLLM-Copilot keys for those switches do nothing. Harness prompt recording and session cleanup remain available from the V sidebar.

**New to the harness lifecycle:** a fresh profile starts on your first configured model; a session title respects the harness's output budget; and unsupported plugin rows raise a notification with Show Log. Completed harness requests reach Dashboard usage every ten seconds. The old ingestIntervalSeconds setting is gone.

**No Copilot?** VSCodium and other compatible editors can run the same extension and harness from Open VSX. Your model servers still do the work. With only your configured models, this extension sends no prompt to GitHub or DeepSeek.

Each editor edition installs its own harness home inside that edition's vLLM-Copilot storage. VS Code, VS Code Insiders, and VSCodium therefore update and keep their sessions separately. Setup, settings, and privacy details: [README](https://github.com/fuzzifikation/vLLM-Copilot#deepseek-harness) and [harness guide](https://github.com/fuzzifikation/vLLM-Copilot/blob/main/docs/harness-ui.md).
