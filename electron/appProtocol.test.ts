import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appEntryUrl, appOrigin, appSchemePrivilege, createAppProtocolHandler, resolveAppAssetPath } from './appProtocol'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function rendererRoot() {
  const root = temp.make('poutine-app-protocol-')
  roots.push(root)
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'index.html'), '<!doctype html><title>app</title>')
  writeFileSync(join(root, 'extra.html'), '<!doctype html><title>extra</title>')
  writeFileSync(join(root, 'assets', 'main.js'), 'export {}')
  writeFileSync(join(root, 'assets', 'sql.wasm'), Buffer.from([0, 97, 115, 109]))
  return root
}

describe('app:// renderer origin (SEC-1/SEC-2)', () => {
  it('is a standard, secure, fetchable, streamable scheme served from one host', () => {
    expect(appOrigin).toBe('app://poutine')
    expect(appEntryUrl).toBe('app://poutine/index.html')
    expect(appSchemePrivilege).toEqual({ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } })
  })

  it('maps app://poutine/<path> strictly into the renderer directory', () => {
    const root = '/Applications/Poutine.app/Contents/Resources/app.asar/dist'
    expect(resolveAppAssetPath(root, 'app://poutine/index.html')).toBe(resolve(root, 'index.html'))
    expect(resolveAppAssetPath(root, 'app://poutine/')).toBe(resolve(root, 'index.html'))
    expect(resolveAppAssetPath(root, 'app://poutine/assets/main.js?v=1#x')).toBe(resolve(root, 'assets', 'main.js'))
    expect(resolveAppAssetPath(root, 'app://poutine/learn-audio/a%20b.mp3')).toBe(resolve(root, 'learn-audio', 'a b.mp3'))
  })

  it('refuses traversal, other hosts and schemes, and encoded separators', () => {
    const root = '/Applications/Poutine.app/Contents/Resources/app.asar/dist'
    // The URL parser already resolves literal and %2e dot segments, so these stay inside.
    expect(resolveAppAssetPath(root, 'app://poutine/../../main/main.js')).toBe(resolve(root, 'main', 'main.js'))
    expect(resolveAppAssetPath(root, 'app://poutine/assets/%2e%2e/%2e%2e/x.js')).toBe(resolve(root, 'x.js'))
    for (const url of [
      'app://poutine/assets/..%2f..%2fmain.js',
      'app://poutine/assets/%2E%2E%2F%2E%2E%2Fmain.js',
      'app://poutine/assets%5c..%5c..%5cmain.js',
      'app://poutine/%00index.html',
      'app://other/index.html',
      'app://user:secret@poutine/index.html',
      'file:///Applications/Poutine.app/Contents/Resources/app.asar/dist/index.html',
      'https://poutine/index.html',
      'not a url',
    ]) {
      expect(resolveAppAssetPath(root, url), url).toBeNull()
    }
  })

  it('serves files with their type and the renderer CSP header', async () => {
    const root = rendererRoot()
    const handler = createAppProtocolHandler({ rendererRoot: root, contentSecurityPolicy: vi.fn(async () => "default-src 'self'") })
    const index = await handler(new Request('app://poutine/index.html'))
    expect(index.status).toBe(200)
    expect(index.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(index.headers.get('content-security-policy')).toBe("default-src 'self'")
    expect(await index.text()).toContain('<title>app</title>')
    const script = await handler(new Request('app://poutine/assets/main.js'))
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    // A worker script gets its CSP from its own response.
    expect(script.headers.get('content-security-policy')).toBe("default-src 'self'")
    expect((await handler(new Request('app://poutine/assets/sql.wasm'))).headers.get('content-type')).toBe('application/wasm')
    expect((await handler(new Request('app://poutine/extra.html'))).status).toBe(403)
  })

  it('answers 404 for a missing file and 403 for a path outside the renderer', async () => {
    const root = rendererRoot()
    const handler = createAppProtocolHandler({ rendererRoot: root, contentSecurityPolicy: async () => '' })
    expect((await handler(new Request('app://poutine/missing.js'))).status).toBe(404)
    expect((await handler(new Request('app://poutine/assets'))).status).toBe(404)
    expect((await handler(new Request('app://poutine/a/..%2f..%2fsecret'))).status).toBe(403)
  })

  it('answers byte ranges so media can seek', async () => {
    const root = rendererRoot()
    writeFileSync(join(root, 'clip.mp3'), Buffer.from('0123456789'))
    const handler = createAppProtocolHandler({ rendererRoot: root, contentSecurityPolicy: async () => '' })
    const partial = await handler(new Request('app://poutine/clip.mp3', { headers: { range: 'bytes=2-5' } }))
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(partial.headers.get('content-type')).toBe('audio/mpeg')
    expect(await partial.text()).toBe('2345')
    const tail = await handler(new Request('app://poutine/clip.mp3', { headers: { range: 'bytes=7-' } }))
    expect(await tail.text()).toBe('789')
    expect((await handler(new Request('app://poutine/clip.mp3', { headers: { range: 'bytes=20-30' } }))).status).toBe(416)
  })
})
