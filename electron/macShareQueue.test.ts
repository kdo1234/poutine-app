import { mkdir, readFile, readdir, truncate, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { maxSourceBytes } from '../src/domain/limits'
import { useTempDirs } from '../src/test/tempDirs'
import { acknowledgeMacShare, appCommandFromMacSharePayload, createMacShareInbox, isMacShareWakeUrl, macShareAppGroupSuffix, macShareIncomingDirectory, macShareReadAllowed, macShareFailedCommand, readMacShareAppGroup, readMacShareQueue, type MacShareFailure, type MacSharePayload } from './macShareQueue'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const tempDirs = useTempDirs('poutine-')

function manifestFailuresOf(payload: MacSharePayload) {
  return Array.isArray(payload.failures) ? payload.failures.filter((reason): reason is string => typeof reason === 'string') : []
}

describe('macShareQueue', () => {
  it('normalizes native share payloads into Quick Entry share commands', () => {
    const files = [{ name: 'Photo.heic', mimeType: 'image/heic', bytes: new Uint8Array([1]) }]
    expect(appCommandFromMacSharePayload({
      text: ' Shared note ',
      html: ' <p>Shared note</p> ',
      url: ' https://example.com/story ',
    }, files)).toEqual({
      id: 'quickEntry.open',
      source: 'share',
      text: 'Shared note',
      html: '<p>Shared note</p>',
      url: 'https://example.com/story',
      files,
    })
    expect(appCommandFromMacSharePayload({}, files)).toEqual({ id: 'quickEntry.open', source: 'share', files })
  })

  it('ignores empty or unsupported payloads', () => {
    expect(appCommandFromMacSharePayload({ text: ' ', url: 123 })).toBeNull()
  })

  it('reads queued shares oldest first, each with its share id, and deletes none of them (STORE-4)', async () => {
    const dir = tempDirs.make('poutine-mac-share-')
    await writeFile(join(dir, '2-B.json'), JSON.stringify({ text: 'Second' }))
    await writeFile(join(dir, '1-A.json'), JSON.stringify({ url: 'https://example.com/first' }))
    await writeFile(join(dir, 'ignored.txt'), 'not json')

    await expect(readMacShareQueue(dir)).resolves.toEqual({
      shares: [
        { shareId: '1-A.json', command: { id: 'quickEntry.open', source: 'share', url: 'https://example.com/first', shareId: '1-A.json' }, failures: [] },
        { shareId: '2-B.json', command: { id: 'quickEntry.open', source: 'share', text: 'Second', shareId: '2-B.json' }, failures: [] },
      ],
      failed: [],
    })
    // A quit, a crash or a window with no vault before the save loses nothing.
    await expect(readdir(dir).then((names) => names.sort())).resolves.toEqual(['1-A.json', '2-B.json', 'failed', 'ignored.txt'])
  })

  // No team id is committed: the folder comes from the built extension's Info.plist, filled from the builder's team.
  it('finds the app group in the built extension, and reads nothing when it names none', async () => {
    const appex = tempDirs.make('poutine-appex-')
    await expect(readMacShareQueue(null)).resolves.toEqual({ shares: [], failed: [] })
    await expect(acknowledgeMacShare('1-A.json', null)).resolves.toBeUndefined()
    expect(readMacShareAppGroup('')).toBeNull()
    expect(readMacShareAppGroup(appex)).toBeNull()
    await mkdir(join(appex, 'Contents'))
    const plist = (value: string) => `<plist><dict>\n  <key>PoutineAppGroupIdentifier</key>\n  <string>${value}</string>\n</dict></plist>\n`
    for (const unfilled of [`$(TeamIdentifierPrefix)${macShareAppGroupSuffix}`, macShareAppGroupSuffix, `YOURTEAMID.com.other.share`]) {
      await writeFile(join(appex, 'Contents', 'Info.plist'), plist(unfilled))
      expect(readMacShareAppGroup(appex)).toBeNull()
    }
    await writeFile(join(appex, 'Contents', 'Info.plist'), plist(`YOURTEAMID.${macShareAppGroupSuffix}`))
    expect(readMacShareAppGroup(appex)).toBe(`YOURTEAMID.${macShareAppGroupSuffix}`)
    expect(macShareIncomingDirectory(`YOURTEAMID.${macShareAppGroupSuffix}`, '/home')).toBe(join('/home', 'Library', 'Group Containers', `YOURTEAMID.${macShareAppGroupSuffix}`, 'incoming'))
  })

  it('deletes a share only when it is acknowledged', async () => {
    const dir = tempDirs.make('poutine-mac-share-')
    await writeFile(join(dir, '1-A.json'), JSON.stringify({ text: 'First' }))
    await acknowledgeMacShare('1-A.json', dir)
    await acknowledgeMacShare('1-A.json', dir)
    await expect(readdir(dir)).resolves.toEqual([])
    await expect(acknowledgeMacShare('../escape.json', dir)).rejects.toThrow(/share id/u)
    await expect(acknowledgeMacShare('nested/1-A.json', dir)).rejects.toThrow(/share id/u)
  })

  it('reads a share that starts with a BOM, and moves every share it cannot open to failed/, keeping its bytes (W7b, FR14)', async () => {
    const dir = tempDirs.make('poutine-mac-share-')
    const bad: Record<string, string> = {
      '2-malformed.json': '{',
      '3-empty.json': '',
      '4-file-only.json': JSON.stringify({ type: 'file', fileUrl: 'file:///tmp/a.pdf' }),
      '5-non-string.json': JSON.stringify({ text: 42, url: ['https://example.com'] }),
      '6-array.json': '[]',
    }
    await writeFile(join(dir, '1-bom.json'), `\uFEFF${JSON.stringify({ text: 'With a BOM' })}`)
    for (const [name, text] of Object.entries(bad)) await writeFile(join(dir, name), text)

    const read = await readMacShareQueue(dir)
    expect(read.shares.map((share) => [share.shareId, share.command.text])).toEqual([['1-bom.json', 'With a BOM']])
    expect(read.failed.map((failure) => failure.shareId)).toEqual(Object.keys(bad))
    expect(read.failed[0]).toEqual({ shareId: '2-malformed.json', reason: 'its file could not be read', movedTo: join(dir, 'failed', '2-malformed.json') })
    for (const [name, text] of Object.entries(bad)) await expect(readFile(join(dir, 'failed', name), 'utf8')).resolves.toBe(text)
    // Out of the queue: the next wake reads only the good share and reports nothing again.
    await expect(readMacShareQueue(dir)).resolves.toMatchObject({ failed: [] })
    expect(macShareFailedCommand(read.failed[2]!).text).toContain('holds no text, link or file')
  })

  describe('staged files (SM3)', () => {
    async function stagedShare(dir: string, shareId: string, files: Record<string, Uint8Array | number>, manifest: Partial<MacSharePayload> = {}) {
      const folder = `${shareId.replace(/\.json$/u, '')}.files`
      const entries = []
      for (const [name, content] of Object.entries(files)) {
        const copy = join(dir, folder, `copy-${entries.length}`)
        await mkdir(copy, { recursive: true })
        if (typeof content === 'number') { await writeFile(join(copy, name), ''); await truncate(join(copy, name), content) }
        else await writeFile(join(copy, name), content)
        entries.push({ path: `${folder}/copy-${entries.length}/${name}`, name, mimeType: name.endsWith('.png') ? 'image/png' : 'application/pdf', byteSize: 0 })
      }
      await writeFile(join(dir, shareId), JSON.stringify({ type: 'share', files: entries, failures: [], ...manifest }))
      return folder
    }

    it('reads every staged file into the share and acknowledging removes them with the manifest', async () => {
      const dir = tempDirs.make('poutine-mac-share-')
      const folder = await stagedShare(dir, '1-A.json', { 'One.png': new Uint8Array([1, 2]), 'Two.pdf': new Uint8Array([3]) })
      const read = await readMacShareQueue(dir)
      expect(read.shares[0]?.command.files).toEqual([
        { name: 'One.png', mimeType: 'image/png', bytes: new Uint8Array([1, 2]) },
        { name: 'Two.pdf', mimeType: 'application/pdf', bytes: new Uint8Array([3]) },
      ])
      expect(read.shares[0]?.failures).toEqual([])
      await acknowledgeMacShare('1-A.json', dir)
      await expect(readdir(dir)).resolves.not.toContain(folder)
    })

    it('never reads a file over the cap, and names it and every extension failure', async () => {
      const dir = tempDirs.make('poutine-mac-share-')
      await stagedShare(dir, '1-A.json', { 'Small.png': new Uint8Array([1]), 'Huge.pdf': maxSourceBytes + 1 }, { failures: ['Clip.mov could not be copied.'] })
      const read = await readMacShareQueue(dir)
      expect(read.shares[0]?.command.files?.map((file) => file.name)).toEqual(['Small.png'])
      expect(read.shares[0]?.failures).toEqual(['Clip.mov could not be copied.', '“Huge.pdf” is 50 MB; files over 50 MB can\'t be saved as a source.'])
    })

    it('types a staged file from its bytes and refuses an old Office file with the format to save as (F2)', async () => {
      const dir = tempDirs.make('poutine-mac-share-')
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
      await stagedShare(dir, '1-A.json', { 'Scan.pdf': png, 'Budget.doc': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) })
      const read = await readMacShareQueue(dir)
      expect(read.shares[0]?.command.files).toEqual([{ name: 'Scan.pdf', mimeType: 'image/png', bytes: png }])
      expect(read.shares[0]?.failures).toEqual(['“Budget.doc” is an old Office format. Save it as .docx and add it again.'])
    })

    it('refuses an old Office file, and does not say it was attached', async () => {
      const dir = tempDirs.make('poutine-mac-share-')
      await stagedShare(dir, '1-A.json', { 'Budget.doc': new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'Notes.txt': new TextEncoder().encode('hello') })
      const read = await readMacShareQueue(dir)
      expect(read.shares[0]?.command.files?.map((file) => file.name)).toEqual(['Notes.txt'])
      expect(read.shares[0]?.failures[0]).toMatch(/old Office format/u)
      expect(read.shares[0]?.failures[0]).not.toMatch(/attach/iu)
    })

    it('refuses a file path outside the share\'s own folder (SEC-1)', async () => {
      const dir = tempDirs.make('poutine-mac-share-')
      await writeFile(join(dir, 'secret.txt'), 'secret')
      // Another share's staged file exists: it is still not this share's to read.
      await mkdir(join(dir, '2-B.files', 'x'), { recursive: true })
      await writeFile(join(dir, '2-B.files', 'x', 'secret.txt'), 'secret')
      await writeFile(join(dir, '1-A.json'), JSON.stringify({ text: 'Hi', files: [{ path: '../secret.txt' }, { path: '2-B.files/x/secret.txt' }, { path: '1-A.files/../../secret.txt' }] }))
      const read = await readMacShareQueue(dir)
      expect(read.shares[0]?.command.files).toBeUndefined()
      expect(read.shares[0]?.failures).toEqual(Array.from({ length: 3 }, () => 'A shared file was not saved: its place in the share folder is not valid.'))
    })

    it('moves a share with nothing to save to failed/ with its files, and removes an hour-old unfinished share', async () => {
      const dir = tempDirs.make('poutine-mac-share-')
      const folder = await stagedShare(dir, '1-A.json', { 'Huge.pdf': maxSourceBytes + 1 })
      await mkdir(join(dir, '2-B.files', 'copy'), { recursive: true })
      await mkdir(join(dir, '3-C.files'), { recursive: true })
      const hourAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
      await utimes(join(dir, '2-B.files'), hourAgo, hourAgo)
      const read = await readMacShareQueue(dir)
      expect(read.failed[0]?.reason).toMatch(/^nothing in it could be saved \(“Huge\.pdf” is 50 MB/u)
      await expect(readdir(join(dir, 'failed')).then((names) => names.sort())).resolves.toEqual([folder, '1-A.json'].sort())
      await expect(readdir(dir).then((names) => names.sort())).resolves.toEqual(['3-C.files', 'failed'])
    })
  })

  describe('the share inbox', () => {
    function inboxOver(files: Map<string, MacSharePayload>, failures: MacShareFailure[] = []) {
      const sent: string[] = []
      const gate: { hold: boolean; release: (() => void) | null } = { hold: false, release: null }
      const inbox = createMacShareInbox({
        async read() {
          // The folder is listed when the read starts; a held read returns that listing later.
          const listing = [...files.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([shareId, payload]) => ({ shareId, command: { ...appCommandFromMacSharePayload(payload)!, shareId }, failures: manifestFailuresOf(payload) }))
          if (gate.hold) await new Promise<void>((resolve) => { gate.release = resolve })
          return { shares: listing, failed: [...failures.splice(0)] }
        },
        async remove(shareId) { files.delete(shareId) },
        send(command) { sent.push(command.id === 'share.failed' ? `failed:${command.shareId ?? ''}` : command.shareId ?? command.id) },
      })
      return { inbox, sent, gate }
    }

    it('tells the windows once about a share that could not be opened', async () => {
      const { inbox, sent } = inboxOver(new Map(), [{ shareId: '1-A.json', reason: 'its file could not be read', movedTo: '/q/failed/1-A.json' }])
      await inbox.consume()
      await inbox.consume()
      expect(sent).toEqual(['failed:1-A.json'])
    })

    it('sends a share with the items it could not keep as a notice beside it, once (SM3)', async () => {
      const { inbox, sent } = inboxOver(new Map([['1-A.json', { text: 'Kept', failures: ['Clip.mov could not be copied.'] }]]))
      await inbox.consume()
      await inbox.consume()
      expect(sent).toEqual(['1-A.json', 'failed:1-A.json'])
    })

    it('sends each share once when open-url and app-ready consume at the same time (cold start)', async () => {
      const files = new Map<string, MacSharePayload>([['1-A.json', { text: 'One' }], ['2-B.json', { text: 'Two' }]])
      const { inbox, sent, gate } = inboxOver(files)
      gate.hold = true
      const first = inbox.consume()
      const second = inbox.consume()
      gate.hold = false
      gate.release?.()
      await Promise.all([first, second])
      expect(sent).toEqual(['1-A.json', '2-B.json'])
      await inbox.consume()
      expect(sent).toEqual(['1-A.json', '2-B.json'])
    })

    it('keeps every queued share: two shares are both sent, neither overwrites the other', async () => {
      const files = new Map<string, MacSharePayload>([['1-A.json', { text: 'One' }]])
      const { inbox, sent } = inboxOver(files)
      await inbox.consume()
      files.set('2-B.json', { text: 'Two' })
      await inbox.consume()
      expect(sent).toEqual(['1-A.json', '2-B.json'])
    })

    it('sends a share again when its page went away unacknowledged; an acknowledged one is deleted and never sent again', async () => {
      const files = new Map<string, MacSharePayload>([['1-A.json', { text: 'One' }], ['2-B.json', { text: 'Two' }]])
      const { inbox, sent } = inboxOver(files)
      await inbox.consume()
      inbox.delivered('1-A.json', 7)
      inbox.delivered('2-B.json', 7)
      await expect(inbox.acknowledge('1-A.json')).resolves.toEqual({ ok: true })
      expect([...files.keys()]).toEqual(['2-B.json'])
      expect(inbox.release(7)).toBe(1)
      await inbox.consume()
      expect(sent).toEqual(['1-A.json', '2-B.json', '2-B.json'])
    })

    it('never sends a share again that was acknowledged while a read listed it (the read and the ack do not overlap)', async () => {
      const files = new Map<string, MacSharePayload>([['1-A.json', { text: 'One' }]])
      const { inbox, sent, gate } = inboxOver(files)
      await inbox.consume()
      inbox.delivered('1-A.json', 7)
      // A page re-subscribing asks for a read; it lists the share's file, which still exists.
      gate.hold = true
      const reading = inbox.consume()
      await vi.waitFor(() => expect(gate.release).not.toBeNull())
      // The page saved the share: its acknowledgement arrives while that read is in flight.
      const acknowledged = inbox.acknowledge('1-A.json')
      gate.hold = false
      gate.release?.()
      await Promise.all([reading, acknowledged])
      await expect(acknowledged).resolves.toEqual({ ok: true })
      expect([...files.keys()]).toEqual([])
      await inbox.consume()
      expect(sent).toEqual(['1-A.json'])
    })

    it('refuses to acknowledge a share it never sent (SEC-1)', async () => {
      const files = new Map<string, MacSharePayload>([['1-A.json', { text: 'One' }]])
      const { inbox } = inboxOver(files)
      await expect(inbox.acknowledge('1-A.json')).rejects.toThrow('Unknown share.')
      await expect(inbox.acknowledge('../outside.json')).rejects.toThrow('Unknown share.')
      expect(files.has('1-A.json')).toBe(true)
    })
  })

  it('an unentitled (dev) build reads the app group only after a share wake, never on a plain launch', () => {
    const dev = { groupEntitled: false, temporaryProfile: false }
    expect(macShareReadAllowed({ ...dev, reason: 'app-ready', askedThisRun: false })).toBe(false)
    expect(macShareReadAllowed({ ...dev, reason: 'listener-ready', askedThisRun: false })).toBe(false)
    expect(macShareReadAllowed({ ...dev, reason: 'open-url', askedThisRun: false })).toBe(true)
    expect(macShareReadAllowed({ ...dev, reason: 'page-released', askedThisRun: true })).toBe(true)
    expect(macShareReadAllowed({ groupEntitled: true, temporaryProfile: false, reason: 'app-ready', askedThisRun: false })).toBe(true)
    expect(macShareReadAllowed({ groupEntitled: false, temporaryProfile: true, reason: 'app-ready', askedThisRun: false })).toBe(true)
  })

  it('recognizes the mac share wake URL', () => {
    expect(isMacShareWakeUrl('poutine://share')).toBe(true)
    expect(isMacShareWakeUrl('poutine://object/task_one')).toBe(false)
    expect(isMacShareWakeUrl('not a url')).toBe(false)
  })
})
