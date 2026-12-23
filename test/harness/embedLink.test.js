/**
 * Tripwire on the one policy that stands between a model-written markdown link
 * and the operating system. Named breakages this catches:
 *  - a scheme joining the allow-list. `file://` and `vscode://` are refused on
 *    purpose: the first duplicates the `dsh-resource://` road, the second reaches
 *    workbench commands. Either added "helpfully", nothing else fails;
 *  - a refusal that stops shouting, which returns the user to the silent dead
 *    click the whole link beacon exists to remove;
 *  - an address leaking into a notice or a log line (standing ruling 9).
 */
import { it, expect, beforeEach } from 'vitest'
import * as vscode from 'vscode'
import { openEmbedLink } from '../../src/vscode/harness/harness.js'

/** Lets the unawaited `openExternal().then(...)` chain settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let opened
let warned

beforeEach(() => {
  opened = []
  warned = []
  vscode.env.openExternal = async (uri) => {
    opened.push(String(uri))
    return true
  }
  vscode.window.showWarningMessage = async (message) => {
    warned.push(message)
    return undefined
  }
})

it('hands only web and mail links to the operating system', async () => {
  const allow = ['https://example.com/docs', 'http://example.com/docs', 'mailto:someone@example.com']
  const deny = [
    'vscode://file/c:/users/dev/secret.txt',
    'vscode://command:workbench.action.files.openFolder',
    'file:///c:/users/dev/notes.md',
    'dsh-app://app/settings',
    'javascript:alert(1)',
    'blob:http://127.0.0.1:43171/ce13',
    'data:text/html,x',
    'about:blank',
    'ftp://files.example',
    'http://',
  ]
  for (const url of [...allow, ...deny]) openEmbedLink(url)
  await settle()
  expect(opened).toEqual(allow)
  expect(warned.length).toBe(deny.length)
  // Ruling 9: a refusal names the scheme and never the address it declined.
  expect(warned.some((m) => /example|users|secret|notes|127\.0\.0\.1|c:\/|alert/.test(m))).toBe(false)
})

it('says so out loud when the operating system declines the open', async () => {
  // `openExternal` resolves to false when no default browser or mail handler
  // answers, and that boolean is the only report the API gives.
  vscode.env.openExternal = async () => false
  openEmbedLink('https://example.com/docs')
  await settle()
  expect(warned.length).toBe(1)
  vscode.env.openExternal = async () => {
    throw new Error('no handler')
  }
  openEmbedLink('mailto:someone@example.com')
  await settle()
  expect(warned.length).toBe(2)
})
