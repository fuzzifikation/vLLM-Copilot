import * as vscode from 'vscode';
import { readServers } from '../state/configStore.js';
import { resolveEffectiveServerType, serverEntryProbeModel } from '../../core/backends/gatewayDetect.js';

/**
 * Context key `vllm-copilot.hasUmixerGateway`: true while the server registry
 * contains a `umixer` entry. It gates the **Manage Gateway Server (umixer)**
 * palette entry, so users without a gateway never see a command that can only
 * say "no gateway registered". Written at activation and on every
 * `vllm-copilot.servers` change; nothing else reads it.
 *
 * The check uses the session EFFECTIVE type (ONE-WEEK TEST SCAFFOLDING,
 * docs/umixer-rollout-switch.md): an entry with no stored `serverType` whose
 * `/version` self-describes as umixer counts too, so a team whose URL was
 * silently swapped to a gateway finds the Manage command where they expect it.
 * Entries with a stored type never probe; the memoized probe makes the extra
 * round trip cost at most one request per untyped (url, headers) per window.
 */
export async function setHasGatewayContextKey(): Promise<void> {
  const servers = readServers();
  let has = false;
  for (const entry of servers) {
    if ((await resolveEffectiveServerType(serverEntryProbeModel(entry), servers)) === 'umixer') {
      has = true;
      break;
    }
  }
  void vscode.commands.executeCommand('setContext', 'vllm-copilot.hasUmixerGateway', has);
}
