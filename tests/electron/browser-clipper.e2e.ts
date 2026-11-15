import { request as httpRequest } from 'node:http'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from './electronTest'
import { launchPoutine, removeTempRoot, type PoutineApp } from './electronHarness'
import { browserClipPairingHeader, poutineClipperChromeExtensionId } from '../../electron/security'
import { allowSpecPort } from '../support/socketGuard'
import { asError } from '../../src/domain/errors'

// The browser clipper's owner through the real app's clip server (electron/main.ts
// startBrowserClipServer): the popup's owner picker searches /api/people, and a clip saves the
// picked person's id as the task's owner; a typed name is refused and nothing is written. The
// temporary profile serves clips on its own port (POUTINE_CLIP_SERVER_PORT,
// electron/browserClipPort.ts), so this runs beside the owner's app on 48735.

// R31 clip-server auth: only the clipper's own origin, with the app's pairing code.
const extensionOrigin = `chrome-extension://${poutineClipperChromeExtensionId}`

type ClipAuth = { origin?: string; pairingCode?: string }

/** A request as the extension sends it: to 127.0.0.1 with the extension's Origin and pairing code. */
async function clipServer(port: number, method: 'GET' | 'POST', path: string, body?: unknown, auth: ClipAuth = { origin: extensionOrigin, pairingCode }): Promise<{ status: number; json: Record<string, unknown> }> {
  return await new Promise((resolveResponse, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body)
    const request = httpRequest({
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: { ...(auth.origin ? { origin: auth.origin } : {}), ...(auth.pairingCode ? { [browserClipPairingHeader]: auth.pairingCode } : {}), ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}) },
    }, (response) => {
      let text = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => { text += chunk })
      response.on('end', () => {
        try {
          resolveResponse({ status: response.statusCode ?? 0, json: text ? JSON.parse(text) as Record<string, unknown> : {} })
        } catch (error) {
          reject(asError(error))
        }
      })
    })
    request.on('error', reject)
    if (payload) request.write(payload)
    request.end()
  })
}

let pairingCode = ''

function tasksTitled(vault: string, title: string) {
  const dir = join(vault, 'task')
  if (!existsSync(dir)) return []
  return readdirSync(dir).map((name) => readFileSync(join(dir, name), 'utf8')).filter((text) => text.includes(`name = "${title}"`))
}

test.describe('browser clipper owner', () => {
  let app: PoutineApp | null = null

  test.afterEach(async () => {
    if (app) {
      await app.close()
      removeTempRoot(app)
      app = null
    }
  })

  test('the owner picker finds a person by name, a clip stores the picked id, and a typed name is refused', async () => {
    // Port 0: the app binds an OS-picked port and reports it in its own status.
    app = await launchPoutine({ env: { POUTINE_CLIP_SERVER_PORT: '0' } })
    const vault = app.vaultPath!
    let boundPort = 0
    await expect.poll(async () => {
      boundPort = await app!.page.evaluate(async () => {
        const bridge = (window as unknown as { poutine?: { browserExtensionStatus?: () => Promise<{ clipServerPort?: number | null }> } }).poutine
        return (await bridge?.browserExtensionStatus?.())?.clipServerPort ?? 0
      })
      return boundPort
    }, { timeout: 30_000 }).toBeGreaterThan(0)
    const port = boundPort
    // The app's own OS-picked port: the harness started this server, so the socket guard may let the spec dial it.
    allowSpecPort(port)

    // The server answers on the profile's own port once the app is up.
    await expect.poll(async () => (await clipServer(port, 'GET', '/api/status').catch(() => ({ status: 0, json: {} as Record<string, unknown> }))).json.port, { timeout: 30_000 }).toBe(port)
    // The code Settings ▸ Browser Clipper shows: its own call since 6e1b395e9 (the status no longer carries it).
    pairingCode = await app.page.evaluate(async () => {
      const bridge = (window as unknown as { poutine?: { browserClipPairingCode?: () => Promise<{ pairingCode?: string }> } }).poutine
      return (await bridge?.browserClipPairingCode?.())?.pairingCode ?? ''
    })
    expect(pairingCode).not.toBe('')
    expect((await clipServer(port, 'GET', '/api/status')).json.paired).toBe(true)

    // Another extension, no Origin, or a wrong or missing code are each refused.
    const clipBody = { title: 'Refused page', url: 'https://example.com/refused', markdown: 'x', task: { title: '' } }
    for (const auth of [
      { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', pairingCode },
      { pairingCode },
      { origin: extensionOrigin, pairingCode: 'wrong-code' },
      { origin: extensionOrigin },
    ]) {
      const refused = await clipServer(port, 'POST', '/api/clip', clipBody, auth)
      expect(refused.status, JSON.stringify(auth)).toBeGreaterThanOrEqual(400)
      expect(refused.json.ok).toBe(false)
    }
    expect((await clipServer(port, 'GET', '/api/people?q=Alex', undefined, { origin: extensionOrigin })).status).toBe(401)

    // The popup's owner picker: people from the device index (the vault's index is built at boot).
    await expect.poll(async () => (await clipServer(port, 'GET', '/api/people?q=Alex')).json.people, { timeout: 30_000 })
      .toEqual(expect.arrayContaining([{ id: 'person_demo_alex', label: 'Alex Example' }]))

    const clip = (title: string, ownerId: string) => ({
      title: 'Example page',
      url: 'https://example.com/clipped',
      excerpt: 'An excerpt of the page.',
      markdown: 'Body of the clipped page.',
      task: { title, ownerId },
    })

    const saved = await clipServer(port, 'POST', '/api/clip', clip('Follow up on the clipped page', 'person_demo_alex'))
    expect(saved.status).toBe(200)
    expect(saved.json.ok).toBe(true)
    await expect.poll(() => tasksTitled(vault, 'Follow up on the clipped page').length).toBe(1)
    expect(tasksTitled(vault, 'Follow up on the clipped page')[0]).toMatch(/assignees = \["person_demo_alex"\]/u)

    // A name typed instead of a picked person is refused; nothing is clipped.
    const refused = await clipServer(port, 'POST', '/api/clip', clip('A task with a typed owner', 'Alex Example'))
    expect(refused.json.ok).toBe(false)
    expect(refused.json.reason).toBe('owner-refused')
    expect(String(refused.json.message)).toMatch(/must be a person picked from the list/u)
    const unknownId = await clipServer(port, 'POST', '/api/clip', clip('A task with an unknown owner', 'person_nobody00'))
    expect(unknownId.json.ok).toBe(false)
    expect(unknownId.json.reason).toBe('owner-refused')
    expect(String(unknownId.json.message)).toMatch(/is not a person in this vault/u)
    expect(tasksTitled(vault, 'A task with a typed owner')).toEqual([])
    expect(tasksTitled(vault, 'A task with an unknown owner')).toEqual([])
  })
})
