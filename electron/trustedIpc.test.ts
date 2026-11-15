import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createTrustedIpcMain, currentIpcOp, isTrustedIpcSender, type RawIpcMain } from './trustedIpc'
import { ipcChannels } from '../src/platform/ipcComposition'
import { ipcEvents } from '../src/platform/ipcEvents'
import { isUncheckedIpcValidator, validateIpcArgs } from '../src/platform/ipcContract'
import { decodeIpcError } from '../src/platform/ipcErrorTransport'
import { listeningKeepAwakeChannel } from './listeningKeepAwake'
import { at } from '../src/test/at';

const origin = { devServerOrigin: null, appOrigin: 'app://poutine' }
const devOrigin = { devServerOrigin: 'http://localhost:5173', appOrigin: 'app://poutine' }

function event(frame: unknown) {
  return { senderFrame: frame, returnValue: undefined as unknown }
}
const appFrame = { url: 'app://poutine/index.html?session=a#x', parent: null, isDestroyed: () => false }

/** What the page reads back from a guarded handler's synchronous throw (R14). */
function decodedThrow(call: () => unknown): unknown {
  try {
    call()
  } catch (error) {
    return decodeIpcError(error)
  }
  throw new Error('the call did not throw')
}

function fakeIpc() {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const listeners = new Map<string, Set<(event: unknown, ...args: unknown[]) => unknown>>()
  const ipc = {
    handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, listener) },
    handleOnce: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, listener) },
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener)); return ipc },
    once: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { listeners.set(channel, (listeners.get(channel) ?? new Set()).add(listener)); return ipc },
    removeListener: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { listeners.get(channel)?.delete(listener); return ipc },
    removeHandler: (channel: string) => { handlers.delete(channel) },
  }
  return { ipc: ipc as unknown as RawIpcMain, handlers, listeners }
}

describe('isTrustedIpcSender (SEC-1)', () => {
  it('trusts only the live top-level frame showing the app page', () => {
    expect(isTrustedIpcSender(event(appFrame), origin)).toBe(true)
    expect(isTrustedIpcSender(event({ ...appFrame, url: 'http://localhost:5173/src/x' }), devOrigin)).toBe(true)
    // A frame inside the window (the PDF preview), a navigated-away page, another app:// path.
    expect(isTrustedIpcSender(event({ ...appFrame, parent: appFrame }), origin)).toBe(false)
    expect(isTrustedIpcSender(event({ ...appFrame, url: 'app://poutine/extra.html' }), origin)).toBe(false)
    expect(isTrustedIpcSender(event({ ...appFrame, url: 'https://evil.example/' }), origin)).toBe(false)
    expect(isTrustedIpcSender(event({ ...appFrame, url: 'http://localhost:5173/' }), origin)).toBe(false)
    expect(isTrustedIpcSender(event({ ...appFrame, isDestroyed: () => true }), origin)).toBe(false)
    expect(isTrustedIpcSender(event(null), origin)).toBe(false)
    expect(isTrustedIpcSender({}, origin)).toBe(false)
    expect(isTrustedIpcSender(null, origin)).toBe(false)
  })
})

describe('createTrustedIpcMain', () => {
  it('serves trusted invokes and messages, refuses the rest, and removes wrapped listeners', async () => {
    const { ipc, handlers, listeners } = fakeIpc()
    const rejected = vi.fn()
    const trusted = createTrustedIpcMain(ipc, (e) => isTrustedIpcSender(e, origin), rejected, ipcChannels)
    trusted.handle('vault:readFile', (_e, path) => `read ${path}`)
    const onMessage = vi.fn()
    trusted.on('app:lock-state', onMessage)

    await expect(Promise.resolve(handlers.get('vault:readFile')?.(event(appFrame), 'a.md'))).resolves.toBe('read a.md')
    // The guard's own refusal crosses in the transport's one form (R14).
    expect(decodedThrow(() => handlers.get('vault:readFile')?.(event({ ...appFrame, parent: appFrame }), 'a.md'))).toMatchObject({ message: expect.stringMatching(/the sender is not the app window/u), ipcChannel: 'vault:readFile' })

    const [wrapped] = [...(listeners.get('app:lock-state') ?? [])]
    wrapped?.(event(appFrame), true)
    const untrusted = event({ ...appFrame, url: 'https://evil.example/' })
    wrapped?.(untrusted, false)
    expect(onMessage).toHaveBeenCalledTimes(1)
    expect(untrusted.returnValue).toBeNull()
    expect(rejected).toHaveBeenCalledWith('vault:readFile', 'sender')
    expect(rejected).toHaveBeenCalledWith('app:lock-state', 'sender')

    trusted.removeListener('app:lock-state', onMessage)
    expect(listeners.get('app:lock-state')?.size).toBe(0)
  })

  it('every handler rejection crosses through the one IPC error transport: a coded error keeps its code (R14)', async () => {
    const { ipc, handlers } = fakeIpc()
    const trusted = createTrustedIpcMain(ipc, () => true, undefined, ipcChannels)
    const eacces = () => Object.assign(new Error("EACCES: permission denied, access '/v/a.md'"), { code: 'EACCES' })
    trusted.handle('app:chooseSourceFile', () => { throw eacces() })
    trusted.handle('vault:defaultNewVaultLocation', async () => { throw new Error('plain') })

    const coded = { code: 'EACCES', message: "EACCES: permission denied, access '/v/a.md'" }
    expect(decodedThrow(() => handlers.get('app:chooseSourceFile')?.(event(appFrame)))).toMatchObject(coded)
    const plain = await (handlers.get('vault:defaultNewVaultLocation')?.(event(appFrame)) as Promise<unknown>).catch(decodeIpcError)
    expect(plain).toMatchObject({ name: 'Error', message: 'plain' })
    expect(plain).not.toHaveProperty('code')
  })

  it('X#8: a malformed argument to a write channel is refused before its handler, with the ipc.bad-argument code', async () => {
    const { ipc, handlers, listeners } = fakeIpc()
    const rejected = vi.fn()
    const trusted = createTrustedIpcMain(ipc, () => true, rejected, ipcChannels)
    const write = vi.fn(() => ({ ok: true as const }))
    trusted.handle('vault:queueTextWrite', write)
    const queueTextWrite = handlers.get('vault:queueTextWrite')
    const badArgument = expect.objectContaining({ code: 'ipc.bad-argument' })

    expect(decodedThrow(() => queueTextWrite?.(event(appFrame), 'a.md', 42, {}, {}))).toEqual(badArgument) // content is not a string
    expect(decodedThrow(() => queueTextWrite?.(event(appFrame), { path: 'a.md' }, 'text', {}, {}))).toEqual(badArgument)
    expect(decodedThrow(() => queueTextWrite?.(event(appFrame), 'a.md', 'text', 'createOnly', {}))).toEqual(badArgument)
    expect(decodedThrow(() => queueTextWrite?.(event(appFrame), 'a.md', 'text', {}, {}, 'extra'))).toEqual(badArgument)
    expect(write).not.toHaveBeenCalled()
    expect(rejected).toHaveBeenCalledWith('vault:queueTextWrite', 'arguments')

    await expect(Promise.resolve(queueTextWrite?.(event(appFrame), 'a.md', 'text', {}, {}))).resolves.toEqual({ ok: true })
    expect(write).toHaveBeenCalledWith(expect.anything(), 'a.md', 'text', {}, {})

    // A malformed message is dropped; a sync one answers null instead of blocking its sender.
    const onDragOut = vi.fn()
    trusted.on('object:drag-out', onDragOut)
    const [dragOut] = [...(listeners.get('object:drag-out') ?? [])]
    const malformed = event(appFrame)
    dragOut?.(malformed, 'not an object')
    expect(onDragOut).not.toHaveBeenCalled()
    expect(malformed.returnValue).toBeNull()
  })

  it('X#8: only a channel in the table, of its own kind, registers', () => {
    const trusted = createTrustedIpcMain(fakeIpc().ipc, () => true, undefined, ipcChannels)
    expect(() => (trusted.handle as (channel: string, listener: () => unknown) => void)('app:notInTable', () => null)).toThrow('not in the channel table')
    expect(() => (trusted.handle as (channel: string, listener: () => unknown) => void)('app:lock-state', () => null)).toThrow('not in the channel table')
    expect(() => (trusted.on as (channel: string, listener: () => unknown) => void)('vault:readFile', () => null)).toThrow('not in the channel table')
  })

  it('main.ts registers every IPC handler through the wrapper (no raw ipcMain anywhere in electron/)', () => {
    const main = readFileSync('electron/main.ts', 'utf8')
    expect(main).toMatch(/ipcMain as electronIpcMain/u)
    expect(main.match(/\belectronIpcMain\b/gu)).toHaveLength(2) // the import alias and createTrustedIpcMain(electronIpcMain, …)
    expect(main).toMatch(/const ipcMain = createTrustedIpcMain\(\s*electronIpcMain,/u)
    // Every module under electron/ (recursively): none imports the raw ipcMain or reaches it
    // through the electron namespace; modules register on the wrapper main passes them.
    const others = (readdirSync('electron', { recursive: true }) as string[])
      .filter((name) => /\.ts$/u.test(name) && name !== 'main.ts' && !name.endsWith('.test.ts'))
    expect(others.length).toBeGreaterThan(50)
    for (const name of others) {
      const source = readFileSync(join('electron', name), 'utf8')
      expect(source, name).not.toMatch(/import\s*\{[^}]*\bipcMain\b[^}]*\}\s*from\s*'electron'/u)
      expect(source, name).not.toMatch(/\belectron\.ipcMain\b/u)
    }
    // In main.ts every registration is on the wrapper: no electronIpcMain.handle/on anywhere.
    expect(main).not.toMatch(/\belectronIpcMain\.(?:handle|handleOnce|on|once)\(/u)
    expect(main.indexOf('const ipcMain = createTrustedIpcMain(')).toBeLessThan(main.search(/\bipcMain\.(?:handle|handleOnce|on|once)\(/u))
  })
})

describe('X#8 the IPC channel table is the only way between the renderer and main (SEC-1)', () => {
  const electronSources = (readdirSync('electron', { recursive: true }) as string[])
    .filter((name) => /\.ts$/u.test(name) && !name.endsWith('.test.ts') && !name.startsWith('testFixtures/'))
    .map((name) => ({ name, source: readFileSync(join('electron', name), 'utf8') }))
  const kindOf = (channel: string) => (ipcChannels as Record<string, { kind: string } | undefined>)[channel]?.kind
  // A registration on the trusted wrapper (main's `ipcMain`, a module's `ipc`): a literal channel, or the one constant.
  const registration = /\b(?:ipc|ipcMain)\??\.(handle|handleOnce|on|once)\(\s*(?:'([^']+)'|(listeningKeepAwakeChannel)\b|([A-Za-z_$][\w$.]*))/gu
  const registered = new Map<string, string>()

  it('every registration in electron/ names a table channel of its own kind', () => {
    for (const { name, source } of electronSources) {
      if (name === 'trustedIpc.ts') continue
      for (const match of source.matchAll(registration)) {
        const [, , literal, constant, other] = match
        const method = at(match, 1)
        expect(other, `${name}: ${match[0]} must name its channel as a literal`).toBeUndefined()
        const channel = literal ?? (constant ? listeningKeepAwakeChannel : '')
        expect(kindOf(channel), `${name}: ${method}('${channel}') is not a ${method.startsWith('handle') ? 'invoke' : 'message'} channel in src/platform/ipcChannels.ts`)
          .toBe(method.startsWith('handle') ? 'invoke' : 'message')
        registered.set(channel, name)
      }
    }
    // No dead row: every channel in the table is registered somewhere.
    expect(Object.keys(ipcChannels).filter((channel) => !registered.has(channel))).toEqual([])
  })

  it('the preload reaches main only through invokeIpc / sendIpc / sendSyncIpc, each naming a table channel', () => {
    for (const { name, source } of electronSources) {
      const raw = [...source.matchAll(/\bipcRenderer\.(?:invoke|send|sendSync|postMessage)\(\s*([^,)]*)/gu)].map((match) => match[1])
      // The three helpers forward their typed `channel`; nothing else calls ipcRenderer to main.
      expect(raw.filter((channel) => channel !== 'channel'), `${name}: a raw ipcRenderer call bypasses the channel table`).toEqual([])
      if (name !== 'preload.ts') expect(raw, `${name}: only the preload talks to main`).toEqual([])
    }
    const preload = readFileSync('electron/preload.ts', 'utf8')
    // Invoke is bound once (Electron's invoke is untyped) and then called as invokeChannel.
    // send and sendSync still forward the table channel themselves. No raw invoke( call.
    expect(preload.match(/\bipcRenderer\.(?:send|sendSync)\(channel, \.\.\.args\)/gu)).toEqual([
      'ipcRenderer.send(channel, ...args)',
      'ipcRenderer.sendSync(channel, ...args)',
    ])
    expect(preload.match(/\bipcRenderer\.invoke\(/gu)).toBeNull()
    expect(preload).toContain('const invokeChannel = ipcRenderer.invoke as ')
    expect(preload).toContain('invokeChannel(channel, { op: crypto.randomUUID() }, ...args)')
    for (const match of preload.matchAll(/\b(invokeIpc|sendIpc|sendSyncIpc)\(\s*'([^']+)'/gu)) {
      const helper = at(match, 1)
      const channel = at(match, 2)
      expect(kindOf(channel), `preload ${helper}('${channel}')`).toBe(helper === 'invokeIpc' ? 'invoke' : 'message')
    }
    // No result type is re-asserted at the call: it is the row's.
    expect(preload).not.toMatch(/\b(?:invokeIpc|sendSyncIpc)\([^)]*\)\s+as\s/u)
  })

  // SEC-1: every object or array argument is checked field by field (`v.shape`, `v.arrayOf`,
  // `v.record`, from scripts/dev/codemods/58-ipc-shapes.mjs). A row argument that is only a
  // container check (`v.object`, `v.array`, `v.unknown`, a record or array of unknown) is listed
  // here, `channel#argument`, with why its contents have no shape.
  const containerOnly: Record<string, string> = {
    'app:writeSettings#0': 'a settings patch may carry any setting key; assertRendererSettingsPatch checks it against the stored settings before the write',
    'app:appendPowerLog#0': 'a power event entry is written whole as one JSON log line and no code reads a field of it back',
    'vault:appendLog#1': 'vault day-log entries carry per-event fields and are appended whole as JSON lines to the sender vault\'s own log',
    'learn-kernel:send#0': 'a Pyodide kernel protocol message, forwarded as-is to the kernel process, which parses it',
  }

  it('every object or array argument has a shape, unless it is allowlisted with a reason', () => {
    const unchecked = Object.entries(ipcChannels).flatMap(([channel, spec]) =>
      spec.args.flatMap((validate, index) => (isUncheckedIpcValidator(validate) ? [`${channel}#${index}`] : [])))
    expect(unchecked.sort()).toEqual(Object.keys(containerOnly).sort())
  })

  const layout = { activeWorkspaceTabId: 'a', activeRightWorkspaceTabIds: [], rightWorkspaceTabGroups: [], workspacePanels: [{ id: 'a', vaultId: 'v', type: 'welcome' }] }
  it.each<[channel: string, why: string, valid: unknown[], malformed: unknown[]]>([
    ['vault:queueTextWrite', 'an unknown condition key', ['a.md', 'text', { createOnly: true }, {}], ['a.md', 'text', { createOnly: true, force: true }, {}]],
    ['vault:queueTextWrite', 'a revision that is not a string', ['a.md', 'text', { expectedRevision: 'r1' }, { agentRunId: 'run' }], ['a.md', 'text', { expectedRevision: 3 }, {}]],
    ['vault:writeBinaryFile', 'an unknown attribution key', ['a.png', new Uint8Array([1]), {}], ['a.png', new Uint8Array([1]), { agentRunId: 'run', agent: 'x' }]],
    ['vault:queueTextWrite', 'an attribution run id that is not a string', ['a.md', 'text', {}, { agentRunId: 'run' }], ['a.md', 'text', {}, { agentRunId: 7 }]],
    ['vault:fileBatch', 'a batch op run id that is not a string', ['/v', [{ type: 'write', path: 'a.md', content: 'x', agentRunId: 'run' }]], ['/v', [{ type: 'write', path: 'a.md', content: 'x', agentRunId: 7 }]]],
    ['vault:deleteFile', 'an attribution run id that is not a string', ['a.md', {}], ['a.md', { agentRunId: 7 }]],
    ['tracker:setCredential', 'an auth type outside the union', ['gitlab', { siteUrl: 'https://g', authType: 'bearer', token: 't' }], ['gitlab', { siteUrl: 'https://g', authType: 'oauth', token: 't' }]],
    ['tracker:setCredential', 'a missing token', ['gitlab', { siteUrl: 'https://g', authType: 'basic', username: 'k', token: 't' }], ['gitlab', { siteUrl: 'https://g', authType: 'basic' }]],
    ['app:resolveSyncConflict', 'a decision outside the union', [{ root: '/v', id: 'c', decision: 'keepLocal' }], [{ root: '/v', id: 'c', decision: 'deleteAll' }]],
    ['app:lanSyncCommand', 'a command outside the union', [{ id: 'c1', command: 'scan' }], [{ id: 'c1', command: 'rm_rf' }]],
    ['window-session:save-tab-layout', 'a panel type outside the union', [{ sessionId: 'w', vaultId: 'v', layout }], [{ sessionId: 'w', vaultId: 'v', layout: { ...layout, workspacePanels: [{ id: 'a', vaultId: 'v', type: 'shell' }] } }]],
    ['window-session:save-tab-layout', 'an unknown request key', [{ sessionId: 'w', vaultId: 'v', layout }], [{ sessionId: 'w', vaultId: 'v', layout, extra: true }]],
  ])('SEC-1: %s refuses %s', (channel, _why, valid, malformed) => {
    expect(validateIpcArgs(ipcChannels, channel, valid)).toEqual(valid)
    expect(() => validateIpcArgs(ipcChannels, channel, malformed)).toThrow(expect.objectContaining({ code: 'ipc.bad-argument' }))
  })

  const badArgument = expect.objectContaining({ code: 'ipc.bad-argument' })
  it('peels a leading operation envelope and still refuses an extra argument or an unknown shape key', async () => {
    const peeled: { op?: string } = {}
    expect(validateIpcArgs(ipcChannels, 'vault:readFile', [{ op: 'read-1' }, 'a.md'], peeled)).toEqual(['a.md'])
    expect(peeled.op).toBe('read-1')
    expect(validateIpcArgs(ipcChannels, 'vault:readFile', ['a.md'])).toEqual(['a.md'])
    // Left-off optional arguments: the envelope is not one longer than the row, and it is not the argument.
    expect(validateIpcArgs(ipcChannels, 'vault:choose', [{ op: 'choose-1' }])).toEqual([undefined])
    expect(validateIpcArgs(ipcChannels, 'secrets:setProviderKey', [{ op: 'key-1' }, 'openai', 'sk'])).toEqual(['openai', 'sk', undefined])
    // A real argument that is itself `{ op }` is not peeled.
    expect(validateIpcArgs(ipcChannels, 'app:appendPowerLog', [{ op: 'read' }])).toEqual([{ op: 'read' }])
    const logged: { op?: string } = {}
    expect(validateIpcArgs(ipcChannels, 'app:appendPowerLog', [{ op: 'power-1' }, { kind: 'sleep' }], logged)).toEqual([{ kind: 'sleep' }])
    expect(logged.op).toBe('power-1')
    expect(validateIpcArgs(ipcChannels, 'app:lanSyncCommand', [{ id: 'c1', command: 'scan', op: 'op-1' }])).toEqual([{ id: 'c1', command: 'scan', op: 'op-1' }])
    expect(() => validateIpcArgs(ipcChannels, 'vault:readFile', ['a.md', 'extra'])).toThrow(badArgument)
    expect(() => validateIpcArgs(ipcChannels, 'vault:readFile', [{ op: 'read-1' }, 'a.md', 'extra'])).toThrow(badArgument)
    expect(() => validateIpcArgs(ipcChannels, 'vault:readFile', [{ op: 'bad id' }, 'a.md'])).toThrow(badArgument)
    expect(() => validateIpcArgs(ipcChannels, 'vault:readFile', [{ op: 'x', extra: true }, 'a.md'])).toThrow(badArgument)
    expect(() => validateIpcArgs(ipcChannels, 'app:lanSyncCommand', [{ id: 'c1', command: 'scan', extra: true }])).toThrow(badArgument)
    expect(() => validateIpcArgs(ipcChannels, 'app:lanSyncCommand', [{ id: 'c1', command: 'scan', op: 'bad id' }])).toThrow(badArgument)

    const { ipc, handlers } = fakeIpc()
    const trusted = createTrustedIpcMain(ipc, () => true, undefined, ipcChannels)
    const read = vi.fn(async () => currentIpcOp() ?? '')
    trusted.handle('vault:readFile', read)
    await expect(Promise.resolve(handlers.get('vault:readFile')?.(event(appFrame), { op: 'read-1' }, 'a.md'))).resolves.toBe('read-1')
    expect(read).toHaveBeenCalledWith(expect.anything(), 'a.md')
    expect(currentIpcOp()).toBeUndefined()
  })

  it('PoutineApi and PlatformApi take a forwarding method\'s types from its row, never restate them', () => {
    // The codemod's dry run lists what it would still rewrite: a member restated beside the table.
    const drift = execFileSync(process.execPath, ['scripts/dev/codemods/58-ipc-bridge-methods.mjs'], { encoding: 'utf8' })
    expect(drift).toMatch(/^src\/vite-env\.d\.ts PoutineApi: 0 members/mu)
    expect(drift).toMatch(/^src\/platform\/platformApiTypes\.ts PlatformApi: 0 members/mu)
    expect(Number(/^(\d+) preload methods forward/mu.exec(drift)?.[1])).toBeGreaterThan(150)
  })
})

describe('X#8 gap 3: every main -> renderer event goes through the event table (SEC-1)', () => {
  const electronSources = (readdirSync('electron', { recursive: true }) as string[])
    .filter((name) => /\.ts$/u.test(name) && !name.endsWith('.test.ts') && !name.startsWith('testFixtures/'))
    .map((name) => ({ name, source: readFileSync(join('electron', name), 'utf8') }))
  const preload = readFileSync('electron/preload.ts', 'utf8')

  it('main sends a window an event only through sendIpcEvent / postIpcEvent', () => {
    for (const { name, source } of electronSources) {
      if (name === 'ipcEvents.ts') continue
      // A WebContents (a window's, or an IPC event's sender) is only ever passed to the helpers.
      const raw = source.match(/\b(?:webContents|sender)\??\.(?:send|postMessage)\(/gu) ?? []
      expect(raw, `${name}: a raw send to a window bypasses src/platform/ipcEvents.ts`).toEqual([])
    }
  })

  it('the preload listens only through onIpcEvent, and every row has a listener', () => {
    for (const { name, source } of electronSources) {
      const raw = [...source.matchAll(/\bipcRenderer\.(?:on|once|addListener|removeListener|off|removeAllListeners)\(\s*([^,)]*)/gu)].map((match) => match[1])
      // onIpcEvent forwards its typed `channel`; nothing else subscribes to main.
      expect(raw.filter((channel) => channel !== 'channel'), `${name}: a raw ipcRenderer listener bypasses the event table`).toEqual([])
      if (name !== 'preload.ts') expect(raw, `${name}: only the preload listens to main`).toEqual([])
    }
    expect(preload.match(/\bipcRenderer\.(?:on|removeListener)\(channel, received\)/gu)).toHaveLength(2)
    const listened = new Set([...preload.matchAll(/\bonIpcEvent\(\s*'([^']+)'/gu)].map((match) => match[1]))
    // No dead row: every event in the table is listened for.
    expect(Object.keys(ipcEvents).filter((channel) => !listened.has(channel))).toEqual([])
  })
})
