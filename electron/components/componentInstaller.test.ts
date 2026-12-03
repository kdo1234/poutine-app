import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { guardedFetch, startComponentFixtureServer } from '../testFixtures/componentFixtures'
import {
  createStaging,
  downloadVerified,
  installedComponent,
  readInstalledComponents,
  removeComponent,
  removeInsideRoot,
  removeStaleStaging,
  runInstallTool,
  swapInComponent,
} from './componentInstaller'
import { npmTarballUrl } from './componentSources'

const body = Buffer.from('a pinned artifact body')
const digest = (algorithm: 'sha256' | 'sha512', data: Buffer) => ({ algorithm, hex: createHash(algorithm).update(data).digest('hex') })

describe('component owner: downloads', () => {
  let server: Awaited<ReturnType<typeof startComponentFixtureServer>>
  let dir = ''

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'poutine-component-dl-'))
    server = await startComponentFixtureServer({
      '/artifactory/api/npm/npm-remote/@scope/tool/-/tool-1.0.0.tgz': { body },
      '/slow': { body: Buffer.alloc(20_000, 1), trickleMs: 1_000 },
    })
  })

  afterAll(async () => {
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    ['sha256', digest('sha256', body)],
    ['sha512 (npm integrity)', digest('sha512', body)],
  ])('streams a file and checks its %s pin', async (_label, pin) => {
    const file = join(dir, `ok-${pin.algorithm}`)
    await downloadVerified({ url: npmTarballUrl({ npm: `${server.origin}/artifactory/api/npm/npm-remote` }, '@scope/tool', '1.0.0'), name: 'tool-1.0.0.tgz', digest: pin, size: body.length }, file, { fetchImpl: guardedFetch, allowHttpLoopback: true })
    expect(readFileSync(file)).toEqual(body)
  })

  it.each([
    ['a different digest', { digest: { algorithm: 'sha256' as const, hex: '0'.repeat(64) }, size: body.length }],
    ['more bytes than the pin allows', { digest: digest('sha256', body), size: body.length - 1 }],
  ])('fails closed on %s with the host in the message', async (_label, pin) => {
    await expect(downloadVerified({ url: npmTarballUrl({ npm: `${server.origin}/artifactory/api/npm/npm-remote` }, '@scope/tool', '1.0.0'), name: 'tool-1.0.0.tgz', ...pin }, join(dir, 'bad'), { fetchImpl: guardedFetch, allowHttpLoopback: true }))
      .rejects.toMatchObject({ code: 'checksum', message: expect.stringMatching(/^The file from 127\.0\.0\.1:\d+ doesn't match the pinned checksum/) })
  })

  it('refuses plain http to anything but loopback, and loopback http unless allowed', async () => {
    const pin = { name: 'x', digest: digest('sha256', body) }
    await expect(downloadVerified({ url: 'http://mirror.example/x', ...pin }, join(dir, 'x'), { fetchImpl: guardedFetch, allowHttpLoopback: true })).rejects.toThrow(/must use https/)
    await expect(downloadVerified({ url: `${server.origin}/x`, ...pin }, join(dir, 'x'), { fetchImpl: guardedFetch })).rejects.toThrow(/must use https/)
  })

  it('gives up on a download that stalls (W12b)', async () => {
    await expect(downloadVerified({ url: `${server.origin}/slow`, name: 'slow', digest: digest('sha256', Buffer.alloc(20_000, 1)) }, join(dir, 'slow'), { fetchImpl: guardedFetch, allowHttpLoopback: true, stallMs: 100 }))
      .rejects.toMatchObject({ code: 'download', message: expect.stringMatching(/stalled/) })
  })

  it('the network guard refuses every real host', async () => {
    await expect(guardedFetch('https://example.com/x')).rejects.toThrow(/network guard: refused example\.com/)
  })
})

describe('component owner: staging, swap and remove', () => {
  let base = ''
  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'poutine-component-fs-'))
  })
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  const freshRoot = () => join(mkdtempSync(join(base, 'profile-')), 'components')

  async function stage(root: string, id: string, marker: string) {
    const staging = createStaging(root, id)
    writeFileSync(join(staging, 'marker'), marker)
    return staging
  }

  it('swaps a staged version in atomically, records it, and drops the previous version', async () => {
    const root = freshRoot()
    await swapInComponent(root, 'tool', 'v1', await stage(root, 'tool', 'one'))
    expect(installedComponent(root, 'tool')?.version).toBe('v1')
    const pending = await stage(root, 'tool', 'two')
    // Until the swap the old version is still the installed one.
    expect(readFileSync(join(installedComponent(root, 'tool')!.dir, 'marker'), 'utf8')).toBe('one')
    const dir = await swapInComponent(root, 'tool', 'v2', pending, { note: 'kept' })
    expect(readdirSync(join(root, 'tool'))).toEqual(['v2'])
    expect(readFileSync(join(dir, 'marker'), 'utf8')).toBe('two')
    expect(readInstalledComponents(root).tool).toMatchObject({ version: 'v2', note: 'kept' })
    expect(readdirSync(root).filter((entry) => entry.startsWith('.staging-'))).toEqual([])
  })

  it('removes a component and its record, and only inside the root', async () => {
    const root = freshRoot()
    await swapInComponent(root, 'tool', 'v1', await stage(root, 'tool', 'one'))
    await swapInComponent(root, 'other', 'v1', await stage(root, 'other', 'two'))
    await removeComponent(root, 'tool')
    expect(existsSync(join(root, 'tool'))).toBe(false)
    expect(Object.keys(readInstalledComponents(root))).toEqual(['other'])
    await expect(removeInsideRoot(root, join(root, '..', 'elsewhere'))).rejects.toThrow(/outside/)
    await expect(removeInsideRoot(root, root)).rejects.toThrow(/outside/)
    await expect(removeComponent(root, '../escape')).rejects.toThrow(/not a component id/)
  })

  it('refuses to remove through a symlink that leads out of the root', async () => {
    const root = freshRoot()
    mkdirSync(root, { recursive: true })
    const outside = mkdtempSync(join(base, 'outside-'))
    writeFileSync(join(outside, 'precious'), 'keep me')
    symlinkSync(outside, join(root, 'tool'))
    await expect(removeComponent(root, 'tool')).rejects.toThrow(/leads outside/)
    expect(readFileSync(join(outside, 'precious'), 'utf8')).toBe('keep me')
  })

  it('removes abandoned staging folders at launch and nothing else', async () => {
    const root = freshRoot()
    await swapInComponent(root, 'tool', 'v1', await stage(root, 'tool', 'one'))
    // What an earlier run left: a staging folder this process did not make.
    mkdirSync(join(root, '.staging-tool-0badc0de', 'downloads'), { recursive: true })
    // An install the user started before the launch cleanup ran.
    const installing = createStaging(root, 'tool')
    await removeStaleStaging(root)
    expect(readdirSync(root).sort()).toEqual([installing.slice(root.length + 1), 'installed.json', 'tool'].sort())
    await expect(removeStaleStaging(join(base, 'never-created'))).resolves.toBeUndefined()
  })
})

describe('component owner: install tools', () => {
  it('stops a script child that does not exit (CH6)', async () => {
    await expect(runInstallTool(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], {
      env: { PATH: '/usr/bin:/bin' },
      timeout: 300,
    })).rejects.toMatchObject({ name: 'ComponentError', code: 'install' })
  })
})
