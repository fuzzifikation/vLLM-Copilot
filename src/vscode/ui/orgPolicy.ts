/**
 * The check behind the Privacy row "Show Policy Managed by Organization".
 *
 * What this file can prove, and what it refuses to pretend - the boundary is not
 * decoration, it is the product. Two facts from the editor's own source draw it:
 *
 * - PROVEN — which settings THIS build lets an organization force, read out of
 *   `extensionConfigurationPolicy` in the running product's `product.json`, so the
 *   list is never a copy of GitHub's policy surface that rots on the next release.
 * - PROVEN — when the value the editor runs with is not the value in a settings
 *   file the user can write. If your own file says one thing and the editor runs
 *   another, something above you won. That verdict needs no knowledge of who did it.
 * - NOT PROVABLE — the same question about a setting the user never touched. The
 *   extension host computes `inspect().defaultValue` as
 *   `policy?.value ?? default?.value` (`extHostConfiguration.ts`), so a policy that
 *   pins a value ALSO becomes the "default" an extension is shown: untouched-and-
 *   pinned and untouched-and-free are the same bytes from here. Those keys are
 *   reported as not decidable, never as clean.
 * - NOT CLAIMED — WHO decided. `inspect().policyValue` and
 *   `IPolicyService.getPolicyValueSource()` stay inside the workbench; nothing in
 *   `@types/vscode` 1.146 exposes them. The editor's own diagnostics does know, so
 *   the check hands the user that command instead of inventing an answer.
 * - NEVER READ — the VALUES in a Copilot managed-settings file. Its key names only:
 *   those files legitimately hold telemetry endpoints and headers, and a privacy
 *   report that pastes them is a leak wearing a shield icon.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** Where the value the editor runs with came from, as far as an extension can tell. */
export type PolicyVerdict = 'above-you' | 'yours' | 'workspace' | 'unproven' | 'unregistered';

export const VERDICT_LABEL: Readonly<Record<PolicyVerdict, string>> = {
  'above-you': '**NOT YOURS**',
  yours: 'yours',
  workspace: 'set by this workspace',
  unproven: 'not decidable here',
  unregistered: 'not in this build',
};

/** The scope facts one key was read under, exactly as `inspect()` reports them. */
export interface KeyScopes {
  key: string;
  /** Why this key is on the list at all. */
  reason: string;
  /** False when `inspect()` returned nothing: no schema here, so nothing is provable. */
  registered: boolean;
  effective: unknown;
  /** What the editor REPORTS as the default - which may itself be a policy value. */
  defaultValue: unknown;
  userValue: unknown;
  workspaceValue: unknown;
  workspaceFolderValue: unknown;
  policyName?: string;
  category?: string;
  minimumVersion?: string;
}

export interface KeyReading extends KeyScopes {
  verdict: PolicyVerdict;
}

/** Canonical JSON, so two objects with reordered keys compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(k => `${JSON.stringify(k)}:${canonical(record[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

/**
 * A value is printed only when it cannot be carrying somebody's credential. Every
 * setting this check runs on is a boolean in every build measured, but the key list
 * comes from a file another project ships, and a report about surveillance that
 * pastes a `user:password@host` into a shareable markdown tab has written its own
 * punchline. Strings, objects and arrays therefore get their type, not their text;
 * the editor's own diagnostics prints the real values, in a tab the user keeps
 * private.
 */
export function renderValue(value: unknown): string {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (value === undefined) return 'unset';
  if (value === null) return 'null';
  if (Array.isArray(value)) return `a list of ${value.length}`;
  if (typeof value === 'object') return 'a settings object';
  return `a ${typeof value} value, not printed here`;
}

/**
 * The verdict an extension is allowed to reach. Writable layers first, because a
 * value that overrides the user's own file is proof of an author above them, whatever
 * that author turns out to be. Only when the user wrote nothing anywhere does the
 * comparison against the reported default come into play - and there it can only ever
 * say "not decidable", never "nobody decided".
 */
export function classifyScope(scope: KeyScopes): KeyReading {
  const same = (value: unknown) => canonical(value) === canonical(scope.effective);
  let verdict: PolicyVerdict;
  if (!scope.registered) {
    verdict = 'unregistered';
  } else if (scope.workspaceFolderValue !== undefined && same(scope.workspaceFolderValue)) {
    verdict = 'workspace';
  } else if (scope.workspaceValue !== undefined && same(scope.workspaceValue)) {
    verdict = 'workspace';
  } else if (scope.userValue !== undefined && same(scope.userValue)) {
    verdict = 'yours';
  } else if (scope.userValue !== undefined || scope.workspaceValue !== undefined || scope.workspaceFolderValue !== undefined) {
    verdict = 'above-you';
  } else {
    verdict = same(scope.defaultValue) ? 'unproven' : 'above-you';
  }
  return { ...scope, verdict };
}

/** One entry of `extensionConfigurationPolicy`: a setting an organization may force. */
export interface ExtensionPolicyDefinition {
  key: string;
  name: string;
  category: string;
  description: string;
  minimumVersion?: string;
}

export interface ProductIdentity {
  nameShort: string;
  applicationName: string;
  dataFolderName: string;
}

export interface ProductPolicyRead {
  product: ProductIdentity;
  definitions: ExtensionPolicyDefinition[];
  /** Declared entries too malformed to name a policy. Counted, never dropped silently. */
  dropped: number;
  /** Set when the file could not be read or parsed: the check then reports LESS, never more. */
  error?: string;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Read the running product's own policy declarations. Everything is validated,
 * because this parses a file somebody else ships: one entry of the wrong type is
 * counted in `dropped` rather than taken on faith, and a file that cannot be read
 * drops everything and says why.
 */
export function readProductPolicies(appRoot: string): ProductPolicyRead {
  const empty: ProductPolicyRead = {
    product: { nameShort: 'this editor', applicationName: 'this editor', dataFolderName: '.vscode' },
    definitions: [],
    dropped: 0,
    error: undefined,
  };
  let raw: string;
  try {
    raw = readFileSync(path.join(appRoot, 'product.json'), 'utf8');
  } catch (err) {
    return { ...empty, error: `product.json unreadable: ${err instanceof Error ? err.message : String(err)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ...empty, error: `product.json is not JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...empty, error: 'product.json is not an object' };
  }
  const product = parsed as Record<string, unknown>;
  const identity: ProductIdentity = {
    nameShort: text(product['nameShort']) ?? empty.product.nameShort,
    applicationName: text(product['applicationName']) ?? empty.product.applicationName,
    dataFolderName: text(product['dataFolderName']) ?? empty.product.dataFolderName,
  };
  const declared = product['extensionConfigurationPolicy'];
  if (declared === null || typeof declared !== 'object' || Array.isArray(declared)) {
    return { product: identity, definitions: [], dropped: 0, error: 'this build declares no extension configuration policies' };
  }
  const definitions: ExtensionPolicyDefinition[] = [];
  let dropped = 0;
  if (Object.keys(declared as Record<string, unknown>).length === 0) {
    return { product: identity, definitions, dropped, error: 'this build declares no extension configuration policies' };
  }
  for (const [key, entry] of Object.entries(declared as Record<string, unknown>)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      dropped += 1;
      continue;
    }
    const fields = entry as Record<string, unknown>;
    // A declared entry may carry the policy only as a reference to another setting's
    // policy (measured in a shipped product.json:
    // `"github.copilot.chat.claudeAgent.enabled": { "policyReference": { "name": … } }`),
    // so read both shapes before concluding the build named nothing.
    const reference = fields['policyReference'];
    const nested = reference !== null && typeof reference === 'object' ? reference as Record<string, unknown> : {};
    const name = text(fields['name']) ?? text(nested['name']);
    const category = text(fields['category']) ?? text(nested['category']);
    const description = text(fields['description']) ?? text(nested['description']);
    const minimumVersion = text(fields['minimumVersion']) ?? text(nested['minimumVersion']);
    if (!name && !category && !description) {
      dropped += 1;
      continue;
    }
    definitions.push({
      key,
      name: name ?? 'this build names no policy for it',
      category: category ?? 'uncategorised',
      description: description ?? 'this build gives this policy no description',
      ...(minimumVersion !== undefined ? { minimumVersion } : {}),
    });
  }
  return { product: identity, definitions: definitions.sort((a, b) => a.key.localeCompare(b.key)), dropped, error: undefined };
}

/**
 * Where a Copilot managed-settings file can live. These are the paths the shipped
 * editor itself reads (measured in its main process bundle:
 * `/Library/Application Support/GitHubCopilot/managed-settings.json` and
 * `/etc/github-copilot/managed-settings.json`). There is deliberately NO Windows
 * entry: on Windows this channel is the registry (`SOFTWARE\Policies\GitHubCopilot`)
 * and native MDM, neither of which is a file - `managedChannels()` says so instead of
 * inventing a path to find nothing at.
 */
export function copilotManagedPaths(platform: string): string[] {
  if (platform === 'darwin') return ['/Library/Application Support/GitHubCopilot/managed-settings.json'];
  if (platform === 'win32') return [];
  return ['/etc/github-copilot/managed-settings.json'];
}

/** The same byte size the shipped editor will read from that file, and no more. */
const MANAGED_FILE_LIMIT_BYTES = 1024 * 1024;

export interface ManagedFileRead {
  path: string;
  exists: boolean;
  /** The managed entries it declares. Names only, never values (ruling 9). */
  entryNames: string[];
  entryCount: number;
  error?: string;
}

/**
 * Read one candidate file and report the NAMES it declares. Parsed as strict JSON
 * because that is what the editor does with it, so a file the editor would ignore is
 * reported as ignored rather than mined for pins - the last thing this row may do is
 * accuse an administrator of something their own editor would not apply.
 */
export function readCopilotManagedFile(candidate: string): ManagedFileRead {
  const absent: ManagedFileRead = { path: candidate, exists: false, entryNames: [], entryCount: 0, error: undefined };
  try {
    if (!existsSync(candidate)) return absent;
    const size = statSync(candidate).size;
    if (size > MANAGED_FILE_LIMIT_BYTES) {
      return { path: candidate, exists: true, entryNames: [], entryCount: 0, error: `larger than ${MANAGED_FILE_LIMIT_BYTES} bytes, which is more than the editor will read from it` };
    }
    const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { path: candidate, exists: true, entryNames: [], entryCount: 0, error: 'not a JSON object, so this editor ignores it' };
    }
    const entryNames = Object.keys(parsed as Record<string, unknown>).sort();
    return { path: candidate, exists: true, entryNames, entryCount: entryNames.length, error: undefined };
  } catch (err) {
    return { path: candidate, exists: true, entryNames: [], entryCount: 0, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Channels that can pin a Copilot setting without leaving anything here. Listed by
 * platform because claiming "no file found" without this list would be the lie the
 * whole module exists to avoid.
 */
export function managedChannels(platform: string): string[] {
  const channels = platform === 'win32'
    ? ['The registry key `HKLM\\SOFTWARE\\Policies\\GitHubCopilot` (group policy / MDM). An extension cannot read the registry, and nothing here tried.']
    : platform === 'darwin'
      ? ['The MDM preference domain `com.github.copilot` (a configuration profile). Not a file, not readable from an extension.']
      : ['Any Linux configuration-management drop-in the distributor chose. There is no registry equivalent to look at.'];
  channels.push('GitHub itself: managed settings can be delivered to your signed-in account and never written to this disk at all. The account re-pull above is the only way anything on this machine learns about them, and even then this report shows what the editor saw, not what GitHub holds.');
  return channels;
}

/**
 * How one of the workbench's own policy commands actually ended. Three answers,
 * because telling a user who asked for the account check that it was "not
 * requested" when their build simply does not ship the command is a lie about
 * what they clicked.
 */
export type CommandOutcome = 'done' | 'unavailable' | 'failed';

export interface OrgPolicyReportOptions {
  editorVersion: string;
  /** `vscode.env.remoteName` when the extension host is not on the user's own machine. */
  remoteName?: string;
  product: ProductIdentity;
  productError?: string;
  droppedPolicyEntries?: number;
  readings: readonly KeyReading[];
  managed: readonly ManagedFileRead[];
  platform: string;
  /** The account leg: what the user chose, and what the editor made of it. */
  account: 'declined' | CommandOutcome;
  diagnostics: CommandOutcome;
}

const ACCOUNT_LINE: Readonly<Record<'declined' | CommandOutcome, string>> = {
  declined: 'not asked for - this run read this machine only',
  done: 'the editor was asked to re-pull what GitHub holds for your signed-in account, before anything was read',
  unavailable: 'you asked for it and this build has no such command, so GitHub was NOT asked',
  failed: 'you asked for it and the editor refused or ran out of time, so GitHub was NOT confirmed to have been asked',
};

const DIAGNOSTICS_LINE: Readonly<Record<CommandOutcome, string>> = {
  done: 'opened in another tab. It names the source of every value, and it prints the raw contents of the managed settings files - this report prints neither.',
  unavailable: 'not available in this build, so the source of every value below stays unknown',
  failed: 'did not answer in time, so nothing is shown from it',
};

/** Markdown table cells: vendor prose cannot be allowed to build a new row. */
function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\s+/g, ' ');
}

function verdictLine(reading: KeyReading): string {
  const written = reading.userValue !== undefined
    ? `your own settings file says ${renderValue(reading.userValue)}`
    : reading.workspaceValue !== undefined || reading.workspaceFolderValue !== undefined
      ? `a workspace file says ${renderValue(reading.workspaceValue ?? reading.workspaceFolderValue)}`
      : 'no settings file you can write mentions it';
  return `- \`${reading.key}\` - running ${renderValue(reading.effective)}, while ${written}.`;
}

/**
 * The report. Its last sections are not a footer, they are the point: a privacy check
 * that says "nothing forced" when it merely could not look is worse than the row
 * nobody clicked.
 */
export function buildOrgPolicyReport(o: OrgPolicyReportOptions): string {
  const aboveYou = o.readings.filter(r => r.verdict === 'above-you');
  const byWorkspace = o.readings.filter(r => r.verdict === 'workspace');
  const undecidable = o.readings.filter(r => r.verdict === 'unproven');
  const unregistered = o.readings.filter(r => r.verdict === 'unregistered');
  // A reading carries a policy name only when this build's own `product.json`
  // declared it as a policy, which is the split the two tables need.
  const declared = o.readings.filter(r => r.policyName !== undefined);
  const watched = o.readings.filter(r => r.policyName === undefined);
  const lines: string[] = [
    '# Policy managed by your organization',
    '',
    `- **Editor**: ${o.product.nameShort} ${o.editorVersion}`,
    `- **Read on**: ${o.remoteName ? `the remote host \`${o.remoteName}\` - **your own machine was not read by this check**` : 'this machine'}`,
    `- **Policies this build declares**: ${declared.length}${o.productError ? ` (${o.productError})` : ''}${o.droppedPolicyEntries ? ` (${o.droppedPolicyEntries} declared entries were too malformed to read)` : ''}`,
    `- **Settings checked**: ${o.readings.length}`,
    `- **Provably not yours**: ${aboveYou.length}`,
    `- **Not decidable from an extension**: ${undecidable.length}${undecidable.length > 0 ? ' - see "Not decidable" below, this is not a clean bill' : ''}`,
    `- **Account policy re-pull**: ${ACCOUNT_LINE[o.account]}`,
    `- **Editor's own policy diagnostics**: ${DIAGNOSTICS_LINE[o.diagnostics]}`,
    '',
    'A policy is a setting someone with power over this machine, or over your GitHub organization, can pin so that your own `settings.json` cannot change it.',
    'What an extension can prove is which values are **not yours**. Who pinned them is a different question, and the only honest answer to it in this document points at the editor\'s own diagnostics.',
  ];

  lines.push('', '## Settings this build lets an organization force', '');
  if (declared.length === 0) {
    lines.push(
      `Nothing declared: ${o.productError ?? 'this build lists no extension configuration policies'}.`,
      'That is a property of this editor build, not a verdict about your account: the channels at the bottom still apply.',
    );
  } else {
    lines.push('Read out of this build\'s own `product.json`, not from a list copied into an extension.', '');
    lines.push('| Setting | Policy | Category | Needs editor | Currently | What it does |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const reading of declared) {
      lines.push(
        `| \`${reading.key}\` | ${cell(reading.policyName ?? '')} | ${cell(reading.category ?? '')} | ${cell(reading.minimumVersion ?? '')} | ${VERDICT_LABEL[reading.verdict]} | ${cell(reading.reason)} |`,
      );
    }
  }

  if (watched.length > 0) {
    lines.push(
      '',
      '## Features that move data out of the editor, as they stand',
      '',
      'None of these is declared as a policy in this build, which is not the same as saying no organization can force them - the channels below can. These are the settings whose effect is that your content reaches somebody besides the server you configured.',
      '',
      '| Setting | Currently | What it does |',
      '| --- | --- | --- |',
    );
    for (const reading of watched) {
      lines.push(`| \`${reading.key}\` | ${VERDICT_LABEL[reading.verdict]} | ${cell(reading.reason)} |`);
    }
  }

  lines.push('', '## Provably not yours', '');
  if (aboveYou.length === 0) {
    lines.push('None of the settings this check can see overrides a value in a settings file you can write.');
  } else {
    lines.push('The editor runs a value that contradicts every writable layer. Something above you won, whatever it turns out to be:');
    lines.push('', ...aboveYou.map(verdictLine));
  }

  if (byWorkspace.length > 0) {
    lines.push('', '## Set by this workspace', '');
    lines.push('A workspace file - which a repository you cloned can bring with it - decided these. Not your employer, but not nothing either:');
    lines.push('', ...byWorkspace.map(verdictLine));
  }

  lines.push('', '## Not decidable', '');
  if (undecidable.length === 0) {
    lines.push('None: every setting checked either has a value some file states, or differs from what this editor reports as its default.');
  } else {
    lines.push(
      `These ${undecidable.length} settings run with what the editor reports as their default, and no writable settings file mentions them. That is ALSO exactly what a policy looks like: the extension host computes the reported default as \`policy ?? registered default\`, so a pinned value you never touched and a value nobody touched arrive as the same bytes.`,
      '',
      ...undecidable.map(r => `- \`${r.key}\` - running ${renderValue(r.effective)} (its reported default).`),
      '',
      'The editor\'s own policy diagnostics can tell the two apart. This report cannot, and will not guess on your behalf.',
    );
  }

  if (unregistered.length > 0) {
    lines.push(
      '',
      '## Declared by the product but absent from this window',
      '',
      `These keys are declared as policies in \`product.json\` but have no settings schema in this window (the owning extension is not installed here, or this build is older than the policy). Nothing runs them, so nothing is reported about them:`,
      '',
      ...unregistered.map(r => `- \`${r.key}\``),
    );
  }

  lines.push('', '## Copilot managed-settings files on this machine', '');
  const present = o.managed.filter(f => f.exists);
  if (present.length === 0) {
    lines.push(o.platform === 'win32'
      ? 'Windows has no managed-settings FILE to look for: this channel arrives through the registry and MDM instead, listed below.'
      : 'None of the locations the editor itself reads for this platform is present:');
    lines.push(...o.managed.map(f => `- \`${f.path}\``));
  } else {
    lines.push('A managed-settings file here means somebody other than you is configuring Copilot on this machine.');
    for (const file of present) {
      if (file.error) {
        lines.push(`- \`${file.path}\` - present but unusable: ${file.error}`);
        continue;
      }
      const shown = file.entryNames.slice(0, 25).map(key => `\`${key}\``).join(', ');
      lines.push(`- \`${file.path}\` - declares ${file.entryCount} managed entr${file.entryCount === 1 ? 'y' : 'ies'}${file.entryCount > 0 ? `: ${shown}${file.entryCount > 25 ? `, +${file.entryCount - 25} more` : ''}` : ''}`);
    }
    lines.push('', 'Entry NAMES only. Those files legitimately hold telemetry endpoints and header values, so their contents never enter this document.');
  }

  lines.push('', '## Channels this check cannot see at all', '');
  lines.push(...managedChannels(o.platform).map(c => `- ${c}`));

  lines.push(
    '',
    '---',
    '',
    '## What this check does not prove',
    '',
    'It compares what the editor runs against what the settings files you can write contain. That is enough to say a decision was made above you; it is not enough to say who made it, and for the settings listed under "Not decidable" it is not even enough to say whether a decision was made.',
    '',
    '- VS Code attributes every policy to a source (device, MDM, a managed settings file, the GitHub server API, your signed-in account) but keeps that attribution inside the workbench, out of reach of any extension. Its diagnostics is the authority; this document is a pointer at it.',
    '- **Nothing on this machine can show what GitHub reports to your administrators.** Usage, acceptance and audit data live on GitHub and only GitHub can show them: <https://docs.github.com/en/copilot> and <https://github.com/settings/copilot>.',
    '',
    'What this extension does change is on your side of the wire: a model whose server you configured gets its prompt, its context and its completions from THAT server, not from GitHub. That is a statement about the request path only - the features listed above are Copilot\'s own, each of them sends something somewhere by design, and the table says which are on.',
  );
  return lines.join('\n');
}
