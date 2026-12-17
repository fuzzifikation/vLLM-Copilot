/**
 * The organization-policy module: what it may conclude, what it must refuse to
 * conclude, and what it must never print. The scope fixtures are field-for-field
 * the real `ConfigurationInspect` shape on purpose - a fake that cannot express
 * "a policy set this" is a fake that only ever passes on a machine with no policy,
 * which is precisely the failure this feature would have shipped with.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  VERDICT_LABEL,
  buildOrgPolicyReport,
  classifyScope,
  copilotManagedPaths,
  managedChannels,
  readCopilotManagedFile,
  readProductPolicies,
  renderValue,
  type KeyReading,
  type KeyScopes,
  type OrgPolicyReportOptions,
} from '../src/vscode/ui/orgPolicy.js'

let appRoot: string
let scratch: string

beforeEach(() => {
  appRoot = mkdtempSync(path.join(tmpdir(), 'vllmc-policy-product-'))
  scratch = mkdtempSync(path.join(tmpdir(), 'vllmc-policy-scratch-'))
})

afterEach(() => {
  rmSync(appRoot, { recursive: true, force: true })
  rmSync(scratch, { recursive: true, force: true })
})

/** A registered key with nothing written anywhere: the state of a clean laptop. */
function scopes(over: Partial<KeyScopes> = {}): KeyScopes {
  return {
    key: 'github.copilot.chat.reviewAgent.enabled',
    reason: 'Enables the agentic code-review experience.',
    registered: true,
    effective: false,
    defaultValue: false,
    userValue: undefined,
    workspaceValue: undefined,
    workspaceFolderValue: undefined,
    ...over,
  }
}

function reportOptions(readings: readonly KeyReading[], over: Partial<OrgPolicyReportOptions> = {}): OrgPolicyReportOptions {
  return {
    editorVersion: '1.152.0',
    product: { nameShort: 'Code - Insiders', applicationName: 'code-insiders', dataFolderName: 'Code - Insiders' },
    readings,
    managed: [],
    platform: 'linux',
    account: 'declined',
    diagnostics: 'done',
    ...over,
  }
}

describe('what an extension is allowed to conclude about a value', () => {
  it('calls a value the user wrote theirs', () => {
    expect(classifyScope(scopes({ effective: false, defaultValue: true, userValue: false })).verdict).toBe('yours')
  })

  it('calls a value that overrides the user\'s own file not theirs', () => {
    const reading = classifyScope(scopes({ effective: false, defaultValue: true, userValue: true }))
    expect(reading.verdict).toBe('above-you')
    expect(VERDICT_LABEL[reading.verdict]).toBe('**NOT YOURS**')
  })

  it('refuses to call an untouched default clean, because a policy looks identical', () => {
    // The extension host computes `inspect().defaultValue` as
    // `policy?.value ?? default?.value`, so an organization that pinned this value
    // and a colleague who never opened the setting report the SAME bytes here.
    // "nobody touched it" is not knowable from an extension, and claiming it is the
    // lie this whole module was rewritten to stop telling.
    expect(classifyScope(scopes({ effective: false, defaultValue: false })).verdict).toBe('unproven')
  })

  it('notices a value that is neither the user\'s nor the reported default', () => {
    // A machine-scope managed value reaches `get()` without appearing in any layer
    // an extension can name, and without moving the reported default.
    expect(classifyScope(scopes({ effective: false, defaultValue: true })).verdict).toBe('above-you')
  })

  it('credits a workspace folder for the value it actually set', () => {
    expect(classifyScope(scopes({ effective: false, defaultValue: true, workspaceFolderValue: false })).verdict).toBe('workspace')
    expect(classifyScope(scopes({ effective: false, defaultValue: true, workspaceValue: false })).verdict).toBe('workspace')
  })

  it('will not blame a workspace for a value the workspace does not contain', () => {
    // The bug this pins: reading "a workspace layer exists" instead of comparing
    // its value labelled whatever else had forced the key as the workspace's doing,
    // and dropped it out of the above-you count entirely.
    const reading = classifyScope(scopes({ effective: false, defaultValue: true, userValue: true, workspaceValue: true }))
    expect(reading.verdict).toBe('above-you')
  })

  it('says a key with no schema here is not in this build, rather than clean', () => {
    // `inspect()` returns undefined for an unregistered key, so every layer reads
    // undefined and a naive comparison "proves" it runs the default of a setting
    // that does not exist in this window.
    expect(classifyScope(scopes({ registered: false, effective: undefined, defaultValue: undefined })).verdict).toBe('unregistered')
  })

  it('compares object values by content, not by key order', () => {
    const reading = classifyScope(scopes({
      effective: { a: 1, b: [2, 3] },
      defaultValue: {},
      userValue: { b: [2, 3], a: 1 },
    }))
    expect(reading.verdict).toBe('yours')
  })

  it('names every verdict it can produce', () => {
    expect(Object.keys(VERDICT_LABEL).sort()).toEqual(['above-you', 'unproven', 'unregistered', 'workspace', 'yours'])
  })
})

describe('values are printed only when they cannot be carrying a credential', () => {
  it('prints the booleans and numbers every checked key actually is', () => {
    expect(renderValue(true)).toBe('true')
    expect(renderValue(false)).toBe('false')
    expect(renderValue(0)).toBe('0')
  })

  it('prints types, never strings, because a proxy URL is a string with a password in it', () => {
    const secret = 'http://user:s3cret@proxy.example:8080'
    const shown = renderValue(secret)
    expect(shown).toBe('a string value, not printed here')
    // Truncating first and redacting second used to print the first 77 characters,
    // which is the credential and the host. A long value gets no slice at all now.
    expect(renderValue(`${'x'.repeat(200)}s3cret`)).not.toContain('s3cret')
  })

  it('describes the shapes nobody wants quoted', () => {
    expect(renderValue(undefined)).toBe('unset')
    expect(renderValue(null)).toBe('null')
    expect(renderValue([1, 2])).toBe('a list of 2')
    expect(renderValue({ a: 1 })).toBe('a settings object')
  })
})

describe('the policy list comes out of the running product, not out of an extension', () => {
  function productFile(body: unknown): void {
    writeFileSync(path.join(appRoot, 'product.json'), JSON.stringify(body))
  }

  it('reads the declared policy fields', () => {
    productFile({
      nameShort: 'Code - Insiders',
      applicationName: 'code-insiders',
      dataFolderName: 'Code - Insiders',
      extensionConfigurationPolicy: {
        'github.copilot.chat.reviewAgent.enabled': {
          name: 'CopilotReviewAgent',
          category: 'InteractiveSession',
          description: 'Enables the code review agent.',
          minimumVersion: '1.104',
        },
      },
    })
    const read = readProductPolicies(appRoot)
    expect(read.error).toBeUndefined()
    expect(read.product.nameShort).toBe('Code - Insiders')
    expect(read.dropped).toBe(0)
    expect(read.definitions).toEqual([
      {
        key: 'github.copilot.chat.reviewAgent.enabled',
        name: 'CopilotReviewAgent',
        category: 'InteractiveSession',
        description: 'Enables the code review agent.',
        minimumVersion: '1.104',
      },
    ])
  })

  it('follows the policyReference shape a shipped build really uses', () => {
    productFile({
      nameShort: 'Code',
      extensionConfigurationPolicy: {
        'github.copilot.chat.claudeAgent.enabled': { policyReference: { name: 'Claude3PIntegration' } },
      },
    })
    const read = readProductPolicies(appRoot)
    expect(read.definitions[0]?.name).toBe('Claude3PIntegration')
    // Honest about what the file did not say, instead of inventing a description.
    expect(read.definitions[0]?.category).toBe('uncategorised')
    expect(read.definitions[0]?.description).toBe('this build gives this policy no description')
  })

  it('counts a malformed declaration instead of dropping it silently', () => {
    // Otherwise the header's "Policies this build declares: N" under-reports the
    // organization's reach on a build whose file is merely ugly.
    productFile({
      nameShort: 'Code',
      extensionConfigurationPolicy: {
        'a.real.key': { name: 'Real', category: 'C', description: 'D' },
        'a.broken.key': 'not an object',
        'also.broken': { unrelated: true },
      },
    })
    const read = readProductPolicies(appRoot)
    expect(read.definitions.map(definition => definition.key)).toEqual(['a.real.key'])
    expect(read.dropped).toBe(2)
  })

  it('admits it read nothing when the file is missing, unreadable or the wrong shape', () => {
    expect(readProductPolicies(path.join(appRoot, 'nowhere')).error).toContain('product.json unreadable')

    writeFileSync(path.join(appRoot, 'product.json'), 'not json at all {')
    expect(readProductPolicies(appRoot).error).toContain('not JSON')

    productFile([])
    expect(readProductPolicies(appRoot).error).toContain('not an object')

    productFile({ nameShort: 'Code', extensionConfigurationPolicy: {} })
    const none = readProductPolicies(appRoot)
    expect(none.definitions).toEqual([])
    expect(none.error).toContain('declares no extension configuration policies')
  })
})

describe('the managed-settings file this platform actually has', () => {
  it('offers no file on Windows, because Windows delivers this channel through the registry', () => {
    // Measured: no shipped bundle reads a machine settings file on Windows. A
    // candidate list that invents one ends every run with a reassuring "nothing".
    expect(copilotManagedPaths('win32')).toEqual([])
  })

  it('names the file the shipped editor itself reads, per platform', () => {
    expect(copilotManagedPaths('darwin')).toEqual(['/Library/Application Support/GitHubCopilot/managed-settings.json'])
    expect(copilotManagedPaths('linux')).toEqual(['/etc/github-copilot/managed-settings.json'])
  })

  it('reports an absent file as absent', () => {
    const read = readCopilotManagedFile(path.join(scratch, 'nope.json'))
    expect(read.exists).toBe(false)
    expect(read.entryNames).toEqual([])
    expect(read.error).toBeUndefined()
  })

  it('reports the entry NAMES of a real file and never touches a value', () => {
    const file = path.join(scratch, 'managed-settings.json')
    writeFileSync(file, JSON.stringify({
      'telemetry.headers': { authorization: 'Bearer s3cret-token' },
      'chat_preview_features_enabled': false,
      'telemetry.endpoint': 'https://collector.example:4317',
    }))
    const read = readCopilotManagedFile(file)
    expect(read.exists).toBe(true)
    expect(read.entryCount).toBe(3)
    expect(read.entryNames).toEqual(['chat_preview_features_enabled', 'telemetry.endpoint', 'telemetry.headers'])
    // The whole point of names-only: this file legitimately holds endpoints and
    // header secrets, and a privacy report that quotes it is the leak it reports on.
    expect(JSON.stringify(read)).not.toContain('s3cret-token')
    expect(JSON.stringify(read)).not.toContain('collector.example')
  })

  it('reports a file the editor itself would ignore as ignored, not as empty policy', () => {
    const file = path.join(scratch, 'managed-settings.json')
    writeFileSync(file, '{"unterminated": ')
    const broken = readCopilotManagedFile(file)
    expect(broken.exists).toBe(true)
    expect(broken.error).toContain('Unexpected end')

    writeFileSync(file, '[1,2,3]')
    expect(readCopilotManagedFile(file).error).toContain('this editor ignores it')
  })

  it('refuses a directory cleanly instead of calling it nothing', () => {
    const dir = path.join(scratch, 'managed-settings.json')
    mkdirSync(dir)
    const read = readCopilotManagedFile(dir)
    expect(read.exists).toBe(true)
    expect(read.error).toBeTypeOf('string')
  })

  it('lists the channels it cannot read, on every platform', () => {
    expect(managedChannels('win32')[0]).toContain('SOFTWARE\\Policies\\GitHubCopilot')
    expect(managedChannels('darwin')[0]).toContain('com.github.copilot')
    for (const platform of ['win32', 'darwin', 'linux']) {
      expect(managedChannels(platform).join(' ')).toContain('signed-in account')
    }
  })
})

describe('the report an employee can actually read', () => {
  const policyKey = 'github.copilot.chat.reviewAgent.enabled'
  const egressKey = 'sessions.list.needsYou.enabled'

  function policyReading(over: Partial<KeyScopes> = {}): KeyReading {
    return classifyScope(scopes({
      key: policyKey,
      policyName: 'CopilotReviewAgent',
      category: 'InteractiveSession',
      minimumVersion: '1.104',
      ...over,
    }))
  }

  function egressReading(over: Partial<KeyScopes> = {}): KeyReading {
    return classifyScope(scopes({
      key: egressKey,
      reason: 'Sends session titles and the last agent message to a Copilot decision model.',
      ...over,
    }))
  }

  it('counts what is proven and what is not, separately', () => {
    const report = buildOrgPolicyReport(reportOptions([
      policyReading({ effective: false, defaultValue: true, userValue: true }),
      egressReading(),
    ]))
    expect(report).toContain('- **Provably not yours**: 1')
    expect(report).toContain('- **Not decidable from an extension**: 1')
    expect(report).toContain('this is not a clean bill')
  })

  it('prints the forced key with the value it crushed, and never claims to know who did it', () => {
    const report = buildOrgPolicyReport(reportOptions([policyReading({ effective: false, defaultValue: true, userValue: true })]))
    expect(report).toContain('## Provably not yours')
    expect(report).toContain(`\`${policyKey}\` - running false, while your own settings file says true.`)
    expect(report).toContain('**NOT YOURS**')
    expect(report).toContain('Something above you won, whatever it turns out to be')
    expect(report).toContain('## Settings this build lets an organization force')
    expect(report).toContain('| CopilotReviewAgent | InteractiveSession | 1.104 |')
  })

  it('keeps a workspace decision out of the organization section', () => {
    const report = buildOrgPolicyReport(reportOptions([
      policyReading({ effective: false, defaultValue: true, workspaceValue: false }),
    ]))
    expect(report).toContain('## Set by this workspace')
    expect(report).toContain('which a repository you cloned can bring with it')
    expect(report.indexOf('## Provably not yours')).toBeLessThan(report.indexOf('## Set by this workspace'))
    // The workspace line must not be counted or printed as an override above the user.
    expect(report).toContain('None of the settings this check can see overrides a value in a settings file you can write.')
  })

  it('never says all-clear while a key could still be pinned', () => {
    const undecidable = buildOrgPolicyReport(reportOptions([egressReading()]))
    expect(undecidable).toContain('## Not decidable')
    expect(undecidable).toContain('policy ?? registered default')
    expect(undecidable).toContain('will not guess on your behalf')
    expect(undecidable).not.toContain('None: every setting checked')

    const decided = buildOrgPolicyReport(reportOptions([egressReading({ effective: false, defaultValue: true, userValue: false })]))
    expect(decided).toContain('None: every setting checked')
  })

  it('separates a policy the product declares from a schema this window lacks', () => {
    const report = buildOrgPolicyReport(reportOptions([policyReading({ registered: false, effective: undefined, defaultValue: undefined })]))
    expect(report).toContain('## Declared by the product but absent from this window')
    expect(report).toContain('not in this build')
  })

  it('quotes managed entry names and no values, through the real pipeline', () => {
    const file = path.join(scratch, 'managed-settings.json')
    writeFileSync(file, JSON.stringify({ 'telemetry.headers': { authorization: 'Bearer s3cret-token' }, permissions: { ask: true } }))
    const report = buildOrgPolicyReport(reportOptions([egressReading()], {
      platform: 'linux',
      managed: [readCopilotManagedFile(file)],
    }))
    expect(report).toContain('`permissions`')
    expect(report).toContain('declares 2 managed entries')
    expect(report).toContain('Entry NAMES only')
    expect(report).not.toContain('s3cret-token')
  })

  it('says where it actually looked when the extension host is somebody else\'s machine', () => {
    const local = buildOrgPolicyReport(reportOptions([egressReading()]))
    expect(local).toContain('- **Read on**: this machine')
    const remote = buildOrgPolicyReport(reportOptions([egressReading()], { remoteName: 'wsl+ubuntu-24.04' }))
    expect(remote).toContain('the remote host `wsl+ubuntu-24.04`')
    expect(remote).toContain('**your own machine was not read by this check**')
  })

  it('tells a user who asked for the account check what actually happened to the ask', () => {
    const declined = buildOrgPolicyReport(reportOptions([egressReading()], { account: 'declined' }))
    expect(declined).toContain('not asked for - this run read this machine only')

    const synced = buildOrgPolicyReport(reportOptions([egressReading()], { account: 'done' }))
    expect(synced).toContain('re-pull what GitHub holds for your signed-in account')

    // The regression this pins: one boolean used to render "you never asked" when
    // the user HAD asked and the build simply lacked the command.
    const absent = buildOrgPolicyReport(reportOptions([egressReading()], { account: 'unavailable' }))
    expect(absent).toContain('this build has no such command, so GitHub was NOT asked')
    expect(absent).not.toContain('not asked for')

    const refused = buildOrgPolicyReport(reportOptions([egressReading()], { account: 'failed' }))
    expect(refused).toContain('the editor refused or ran out of time')
  })

  it('does not pretend the editor\'s diagnostics answered when it did not', () => {
    const opened = buildOrgPolicyReport(reportOptions([egressReading()], { diagnostics: 'done' }))
    expect(opened).toContain('prints the raw contents of the managed settings files')
    const missing = buildOrgPolicyReport(reportOptions([egressReading()], { diagnostics: 'unavailable' }))
    expect(missing).toContain('not available in this build')
    expect(missing).toContain('stays unknown')
  })

  it('cannot let vendor prose forge a table row or a heading', () => {
    const hostile = classifyScope(scopes({
      reason: 'Sends data. | # Escape me\n| forged | row |',
      policyName: 'Evil|Policy',
      category: 'Cat\n|',
    }))
    const report = buildOrgPolicyReport(reportOptions([hostile]))
    expect(report).toContain('Evil\\|Policy')
    expect(report).not.toContain('\n| forged |')
  })

  it('ends by saying what it cannot prove, twice over', () => {
    const report = buildOrgPolicyReport(reportOptions([egressReading()]))
    expect(report).toContain('## What this check does not prove')
    expect(report).toContain('https://docs.github.com/en/copilot')
    expect(report).toContain('https://github.com/settings/copilot')
    expect(report).toContain('Nothing on this machine can show what GitHub reports to your administrators')
  })
})
