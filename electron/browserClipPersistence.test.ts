import { writeFileSync } from 'node:fs'
import { readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import { planBrowserClipImport } from '../src/domain/browserClipImport'
import { sha256Hex } from '../src/domain/sources'
import { vaultPathForObject } from '../src/domain/objectSchemas'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../src/domain/objectYaml'
import type { NoteRecord, SourceRecord } from '../src/domain/types'
import { queryFileLinkers } from '../src/services/readModel/fileLinks'
import { nodeTestIndex, testReadModelDb } from '../src/test/readModelTestDb'
import { noteRecordFixture } from '../src/test/recordFixtures'
import { persistBrowserClipImportPlan, tellVaultWindowsOfReclip, type BrowserClipPersistenceDeps } from './browserClipPersistence'
import { writeVaultFileDurably } from './vaultDurableWrite'
import { createVaultWriteQueue, type VaultFileOp, type VaultQueueJobInfo } from './vaultWriteQueue'
import { at } from '../src/test/at';

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const tempDirs = useTempDirs('poutine-')

/** The real `fileLinkers` over a read model whose one note links each of `linked` (vault-relative paths, written as given): the case-folded key and the vault scope are the table's own. */
function indexLinking(linked: readonly string[]): BrowserClipPersistenceDeps['fileLinkers'] {
  const index = nodeTestIndex()
  index.indexWorkspace([], [], [noteRecordFixture({ id: 'note_1', body: linked.map((path) => `![x](/${path})`).join('\n') })], '/vault')
  return async (paths) => queryFileLinkers(testReadModelDb(index), paths)
}

/** A real write queue over a temp vault, its file ops applied with the durable (temp + rename) write main uses. */
async function vaultWithQueue(options: { failOn?: string; hash?: BrowserClipPersistenceDeps['hash'] } = {}) {
  const root = tempDirs.make('poutine-clip-')
  const jobs: Array<{ job: VaultQueueJobInfo; ops: string[] }> = []
  const renamed: string[] = []
  const readText = async (path: string) => readFile(join(root, path), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const readBytes = async (path: string) => readFile(join(root, path)).then((bytes) => new Uint8Array(bytes), (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const queue = createVaultWriteQueue({
    onCommitHealth: () => undefined,
    readText,
    readBytes,
    async apply(op: VaultFileOp, job: VaultQueueJobInfo) {
      if (op.type !== 'write' && op.type !== 'writeBinary' && op.type !== 'delete') throw new Error(`unexpected ${op.type}`)
      if (options.failOn && op.path === options.failOn) throw new Error('ENOSPC: no space left on device')
      const last = jobs.at(-1)
      const entry = op.type === 'delete' ? `delete ${op.path}` : op.path
      if (last?.job.id === job.id) last.ops.push(entry)
      else jobs.push({ job, ops: [entry] })
      const target = join(root, op.path)
      if (op.type === 'delete') return rm(target)
      await mkdir(dirname(target), { recursive: true })
      await writeVaultFileDurably(target, op.type === 'write' ? op.content : op.bytes, {
        vaultRoot: root,
        beforeRename: () => { renamed.push(op.path) },
      })
    },
    commit: async () => ({ committed: true }),
  }, { autoCommit: false })
  const deps: BrowserClipPersistenceDeps = {
    readText,
    readBytes,
    exists: async (path) => (await readText(path).catch(() => '')) !== null,
    hash: options.hash ?? (() => 'abcdef0123456789'),
    fileLinkers: async () => [],
    queue,
  }
  return { root, deps, queue, jobs, renamed, readText }
}

async function examplePlan(overrides: Partial<Parameters<typeof planBrowserClipImport>[0]> = {}) {
  return planBrowserClipImport({
    title: 'Example Page',
    url: 'https://example.com/story',
    excerpt: 'Selected quote',
    screenshot: {
      full: { bytes: new Uint8Array([1, 2, 3]), extension: 'png' },
      thumbnail: { bytes: new Uint8Array([4, 5]), extension: 'webp' },
    },
    now: '2026-07-04T00:00:00.000Z',
    hash: () => 'abcdef0123456789',
    ...overrides,
  })
}

/** The example page's companion note: named by its source (F7). */
const notePath = `note/${(await examplePlan()).note.id}.md`

describe('persistBrowserClipImportPlan', () => {
  it('writes a whole clip as one write-queue job, every file atomically (temp file renamed over the target, STORE-9)', async () => {
    const vault = await vaultWithQueue()
    const plan = await examplePlan()

    await expect(persistBrowserClipImportPlan(plan, vault.deps)).resolves.toEqual({ sourceId: plan.source.id, noteId: plan.note.id, taskId: undefined, keptFiles: [] })

    expect(vault.jobs).toHaveLength(1)
    expect(at(vault.jobs, 0).job.type).toBe('batch')
    const written = [...plan.assets.map((asset) => asset.relativePath), `source/${plan.source.id}.toml`, `note/${plan.note.id}.md`]
    expect([...at(vault.jobs, 0).ops].sort()).toEqual([...written].sort())
    expect([...vault.renamed].sort()).toEqual([...written].sort())
    expect(await vault.readText(notePath)).toContain('sourceId = "source_')
    expect(await vault.readText(`source/${plan.source.id}.toml`)).toContain('name = "Example Page"')
    // No temp file is left behind.
    expect(await readdir(join(vault.root, '.poutine', 'tmp'))).toEqual([])
  })

  it('a write that fails mid-clip leaves no torn file and no orphan: the batch undoes the files it wrote (R11)', async () => {
    const vault = await vaultWithQueue({ failOn: notePath })
    const plan = await examplePlan()
    await expect(persistBrowserClipImportPlan(plan, vault.deps)).rejects.toThrow(/ENOSPC/u)
    expect(await vault.readText(notePath)).toBeNull()
    expect(await vault.readText(`source/${plan.source.id}.toml`)).toBeNull()
    for (const asset of plan.assets) expect(await vault.readText(asset.relativePath), asset.relativePath).toBeNull()
    expect(vault.queue.pendingPaths()).toEqual([])
  })

  it('skips an existing content-addressed screenshot without skipping the objects', async () => {
    const vault = await vaultWithQueue()
    const plan = await examplePlan()
    for (const asset of plan.assets.filter((item) => item.skipIfExists)) {
      await mkdir(dirname(join(vault.root, asset.relativePath)), { recursive: true })
      await writeFile(join(vault.root, asset.relativePath), 'already here')
    }

    await persistBrowserClipImportPlan(plan, vault.deps)

    for (const asset of plan.assets.filter((item) => item.skipIfExists)) {
      expect(at(vault.jobs, 0).ops).not.toContain(asset.relativePath)
      expect(await vault.readText(asset.relativePath)).toBe('already here')
    }
    expect(at(vault.jobs, 0).ops).toContain(notePath)
  })

  it('checks content-addressed files together, then writes the clip once', async () => {
    const vault = await vaultWithQueue()
    const plan = await examplePlan()
    const checked = plan.assets.filter((asset) => asset.skipIfExists).map((asset) => asset.relativePath)
    expect(checked).toHaveLength(2)
    const calls: string[] = []
    const pending: Array<(present: boolean) => void> = []
    vault.deps.exists = (path) => new Promise((resolve) => {
      calls.push(path)
      pending.push(resolve)
    })
    const running = persistBrowserClipImportPlan(plan, vault.deps)
    await vi.waitFor(() => expect(calls).toEqual(checked))
    expect(vault.jobs).toHaveLength(0)
    at(pending, 0)(true)
    at(pending, 1)(false)
    await running
    expect(vault.jobs).toHaveLength(1)
    const ops = at(vault.jobs, 0).ops
    expect(ops).not.toContain(checked[0])
    expect(ops.indexOf(at(checked, 1))).toBeGreaterThan(ops.indexOf(at(plan.assets, 0).relativePath))
    expect(ops.indexOf(notePath)).toBeGreaterThan(ops.indexOf(at(checked, 1)))
  })

  it('a failed existence check clips nothing', async () => {
    const vault = await vaultWithQueue()
    const plan = await examplePlan()
    vault.deps.exists = async () => { throw new Error('EIO: stat failed') }
    await expect(persistBrowserClipImportPlan(plan, vault.deps)).rejects.toThrow(/EIO: stat failed/u)
    expect(vault.jobs).toHaveLength(0)
    expect(await vault.readText(notePath)).toBeNull()
  })

  it('re-clipping a page refreshes its source\'s clipped copy and keeps the user\'s edits, createdAt and unknown fields (STORE-4)', async () => {
    const vault = await vaultWithQueue()
    const first = await examplePlan({ screenshot: undefined, excerpt: '', hash: () => 'aaaaaaaaaaaaaaaa' })
    const sourcePath = `source/${first.source.id}.toml`
    const edited = serializeWorkspaceObject('source', { ...first.source, name: 'My renamed source', projectId: 'project_reading', pinned: true }, { preserveUnknownFrom: null })
    await mkdir(join(vault.root, 'source'), { recursive: true })
    await writeFile(join(vault.root, sourcePath), `${edited}futureField = "kept"\n`)
    const second = await examplePlan({
      title: 'Example Page (updated)',
      screenshot: undefined,
      excerpt: '',
      now: '2026-07-05T00:00:00.000Z',
      hash: () => 'bbbbbbbbbbbbbbbb',
    })

    await persistBrowserClipImportPlan(second, vault.deps)

    const saved = await vault.readText(sourcePath) ?? ''
    expect(parseWorkspaceObjectForKind(saved, 'source') as SourceRecord).toMatchObject({
      name: 'My renamed source',
      projectId: 'project_reading',
      pinned: true,
      createdAt: '2026-07-04T00:00:00.000Z',
      updatedAt: '2026-07-05T00:00:00.000Z',
      contentHash: 'bbbbbbbbbbbbbbbb',
      readableMarkdownPath: second.source.readableMarkdownPath,
    })
    expect(saved).toContain('futureField = "kept"')
    expect(await readdir(join(vault.root, 'note'))).toEqual([`${second.note.id}.md`])
  })

  it('a source edited between the clip\'s read and its job is read and merged again, never overwritten (READ-3)', async () => {
    const vault = await vaultWithQueue()
    const first = await examplePlan({ screenshot: undefined })
    const sourcePath = `source/${first.source.id}.toml`
    await mkdir(join(vault.root, 'source'), { recursive: true })
    await writeFile(join(vault.root, sourcePath), serializeWorkspaceObject('source', first.source, { preserveUnknownFrom: null }))
    let reads = 0
    const deps: BrowserClipPersistenceDeps = {
      ...vault.deps,
      async readText(path) {
        const text = await vault.deps.readText(path)
        // Another writer renames the source right after the clip's first read of it.
        if (path === sourcePath && reads++ === 0) writeFileSync(join(vault.root, sourcePath), (text ?? '').replace('name = "Example Page"', 'name = "Renamed meanwhile"'))
        return text
      },
    }

    await persistBrowserClipImportPlan(await examplePlan({ screenshot: undefined, hash: () => 'cccccccccccccccc' }), deps)

    expect(reads).toBe(2)
    const saved = parseWorkspaceObjectForKind(await vault.readText(sourcePath) ?? '', 'source') as SourceRecord
    expect(saved.name).toBe('Renamed meanwhile')
    expect(saved.contentHash).toBe('cccccccccccccccc')
  })

  it('refuses a task owner or note person that is a name, not a person id, before writing anything (KIND-3)', async () => {
    const vault = await vaultWithQueue()
    const plan = await examplePlan({ task: { title: 'Follow up', ownerId: 'Susie Example' }, createTaskId: () => 'task_clip' })

    await expect(persistBrowserClipImportPlan(plan, vault.deps)).rejects.toThrow(/must be an id/u)
    expect(vault.jobs).toEqual([])
  })

  it('never overwrites an existing source it cannot read: nothing is clipped (READ-2)', async () => {
    const vault = await vaultWithQueue()
    const plan = await examplePlan()
    const deps = { ...vault.deps, readText: async () => { throw new Error('EACCES: permission denied') } }

    await expect(persistBrowserClipImportPlan(plan, deps)).rejects.toThrow(/could not be read/u)
    expect(vault.jobs).toEqual([])
  })

  it('never creates over an existing task: nothing of the clip is written', async () => {
    const vault = await vaultWithQueue()
    const plan = await examplePlan({ task: { title: 'Follow up' }, createTaskId: () => 'task_clip' })
    const taskPath = vaultPathForObject('task', 'task_clip')
    await mkdir(dirname(join(vault.root, taskPath)), { recursive: true })
    await writeFile(join(vault.root, taskPath), 'mine')

    await expect(persistBrowserClipImportPlan(plan, vault.deps)).rejects.toThrow(/already exists/u)
    expect(vault.jobs).toEqual([])
    expect(await vault.readText(taskPath)).toBe('mine')
    expect(await vault.readText(notePath)).toBeNull()
  })

  // F7: a re-clip of the same page updates its one companion note and leaves one set of capture files.
  describe('re-clipping the same page', () => {
    const hash = (content: string | Uint8Array) => sha256Hex(content)
    const firstClip = () => examplePlan({ hash, excerpt: 'First quote' })
    const secondClip = () => examplePlan({
      hash,
      excerpt: 'Second quote',
      now: '2026-07-05T12:00:00.000Z',
      screenshot: { full: { bytes: new Uint8Array([7, 8, 9]), extension: 'png' }, thumbnail: { bytes: new Uint8Array([6]), extension: 'webp' } },
    })
    const assetFiles = async (root: string, plan: { source: SourceRecord }) => (await readdir(join(root, 'assets', plan.source.id))).sort()
    const fileNames = (plan: { assets: Array<{ relativePath: string }> }) => plan.assets.map((asset) => asset.relativePath.split('/').at(-1)).sort()

    it('gives one note and one set of files: the replaced ones are deleted in the same batch, after its writes', async () => {
      const vault = await vaultWithQueue({ hash })
      const first = await firstClip()
      await persistBrowserClipImportPlan(first, vault.deps)
      const second = await secondClip()

      await expect(persistBrowserClipImportPlan(second, vault.deps)).resolves.toMatchObject({ noteId: first.note.id, keptFiles: [] })

      expect(second.note.id).toBe(first.note.id)
      expect(await readdir(join(vault.root, 'note'))).toEqual([`${first.note.id}.md`])
      expect(await readdir(join(vault.root, 'source'))).toEqual([`${first.source.id}.toml`])
      expect(await assetFiles(vault.root, second)).toEqual(fileNames(second))
      const ops = at(vault.jobs, 1).ops
      expect(vault.jobs).toHaveLength(2)
      expect(ops.filter((op) => op.startsWith('delete ')).sort()).toEqual(first.assets.map((asset) => `delete ${asset.relativePath}`).sort())
      expect(ops.findIndex((op) => op.startsWith('delete '))).toBe(ops.length - first.assets.length)
    })

    it('says a second clip of the page was a re-clip, and a first clip was not', async () => {
      const vault = await vaultWithQueue({ hash })
      expect((await persistBrowserClipImportPlan(await firstClip(), vault.deps)).reclipped).toBeUndefined()
      await expect(persistBrowserClipImportPlan(await secondClip(), vault.deps)).resolves.toMatchObject({ reclipped: true })
    })

    it('says an identical second clip was a re-clip too (the note needs no write)', async () => {
      const vault = await vaultWithQueue({ hash })
      await persistBrowserClipImportPlan(await firstClip(), vault.deps)
      await expect(persistBrowserClipImportPlan(await firstClip(), vault.deps)).resolves.toMatchObject({ reclipped: true })
    })

    it('takes the capture fields as one group: a re-clip without a screenshot clears it and deletes its files', async () => {
      const vault = await vaultWithQueue({ hash })
      const first = await firstClip()
      await persistBrowserClipImportPlan(first, vault.deps)
      const second = await examplePlan({ hash, excerpt: 'Second quote', screenshot: undefined })

      await persistBrowserClipImportPlan(second, vault.deps)

      const saved = parseWorkspaceObjectForKind(await vault.readText(`source/${first.source.id}.toml`) ?? '', 'source') as SourceRecord
      expect(saved.readableMarkdownPath).toBe(second.source.readableMarkdownPath)
      expect([saved.screenshotPath, saved.screenshotThumbPath, saved.screenshotHash].filter(Boolean)).toEqual([])
      expect(await assetFiles(vault.root, second)).toEqual(fileNames(second))
    })

    it('updates a companion note the user edited instead of creating a second one', async () => {
      const vault = await vaultWithQueue({ hash })
      const first = await firstClip()
      await persistBrowserClipImportPlan(first, vault.deps)
      const notePathOf = `note/${first.note.id}.md`
      const edited = parseWorkspaceObjectForKind(await vault.readText(notePathOf) ?? '', 'note') as NoteRecord
      await writeFile(join(vault.root, notePathOf), serializeWorkspaceObject('note', { ...edited, body: 'My own words about the page.', pinned: true }, { preserveUnknownFrom: null }))

      await persistBrowserClipImportPlan(await secondClip(), vault.deps)

      expect(await readdir(join(vault.root, 'note'))).toEqual([`${first.note.id}.md`])
      const saved = parseWorkspaceObjectForKind(await vault.readText(notePathOf) ?? '', 'note') as NoteRecord
      expect(saved).toMatchObject({ pinned: true, createdAt: first.note.createdAt, updatedAt: '2026-07-05T12:00:00.000Z', sourceId: first.source.id })
      expect(saved.body).toMatch(/^My own words about the page\.\n\n## Clipped again 2026-07-05\n\n[^]*> Second quote/u)
      // The same clip once more changes nothing in the note.
      await persistBrowserClipImportPlan(await secondClip(), vault.deps)
      expect(await vault.readText(notePathOf)).toBe(serializeWorkspaceObject('note', saved, { preserveUnknownFrom: null }))
    })

    it('a failed write leaves the old files in place', async () => {
      const first = await firstClip()
      const second = await secondClip()
      const vault = await vaultWithQueue({ hash, failOn: `source/${first.source.id}.toml` })
      await vault.deps.queue.batch(first.assets.map((asset) => typeof asset.content === 'string'
        ? { type: 'write', path: asset.relativePath, content: asset.content }
        : { type: 'writeBinary', path: asset.relativePath, bytes: asset.content }))
      await mkdir(join(vault.root, 'source'), { recursive: true })
      await writeFile(join(vault.root, `source/${first.source.id}.toml`), serializeWorkspaceObject('source', first.source, { preserveUnknownFrom: null }))

      await expect(persistBrowserClipImportPlan(second, vault.deps)).rejects.toThrow(/ENOSPC/u)

      for (const asset of first.assets) expect(await vault.readText(asset.relativePath), asset.relativePath).not.toBeNull()
      // The batch's undo (R11) removed only the files it had just created.
      const firstPaths = new Set(first.assets.map((asset) => asset.relativePath))
      const deleted = vault.jobs.flatMap((job) => job.ops).filter((op) => op.startsWith('delete ')).map((op) => op.slice('delete '.length))
      expect(deleted.filter((path) => firstPaths.has(path))).toEqual([])
      for (const asset of second.assets.filter((item) => !firstPaths.has(item.relativePath))) expect(await vault.readText(asset.relativePath), asset.relativePath).toBeNull()
    })

    it('keeps a replaced file the user edited or linked elsewhere, and every one when the index cannot tell', async () => {
      const vault = await vaultWithQueue({ hash })
      const first = await firstClip()
      await persistBrowserClipImportPlan(first, vault.deps)
      const [readable, screenshot, thumb] = [first.source.readableMarkdownPath ?? '', first.source.screenshotPath ?? '', first.source.screenshotThumbPath ?? '']
      await writeFile(join(vault.root, readable), 'I rewrote this copy.')
      vault.deps.fileLinkers = indexLinking([screenshot])

      await expect(persistBrowserClipImportPlan(await secondClip(), vault.deps)).resolves.toMatchObject({
        keptFiles: [{ path: readable, reason: 'edited' }, { path: screenshot, reason: 'linked' }],
      })
      expect(await vault.readText(readable)).toBe('I rewrote this copy.')
      expect(await vault.readText(screenshot)).not.toBeNull()
      expect(await vault.readText(thumb)).toBeNull()

      const other = await vaultWithQueue({ hash })
      await persistBrowserClipImportPlan(first, other.deps)
      other.deps.fileLinkers = async () => { throw new Error('index not ready') }
      const saved = await persistBrowserClipImportPlan(await secondClip(), other.deps)
      expect(saved.keptFiles.map((file) => file.reason)).toEqual(first.assets.map(() => 'unknown'))
      for (const asset of first.assets) expect(await other.readText(asset.relativePath)).not.toBeNull()
    })

    describe('the path lookup decides the delete (READ-3, READ-7)', () => {
      const cleanupCase = async (linkedPaths: (screenshot: string) => string[], askAs: (ask: BrowserClipPersistenceDeps['fileLinkers']) => BrowserClipPersistenceDeps['fileLinkers'] = (ask) => ask) => {
        const vault = await vaultWithQueue({ hash })
        const first = await firstClip()
        await persistBrowserClipImportPlan(first, vault.deps)
        const screenshot = first.source.screenshotPath ?? ''
        vault.deps.fileLinkers = askAs(indexLinking(linkedPaths(screenshot)))
        const saved = await persistBrowserClipImportPlan(await secondClip(), vault.deps)
        return { vault, saved, screenshot }
      }

      it('keeps a file an object links by path', async () => {
        const { vault, saved, screenshot } = await cleanupCase((path) => [path])
        expect(saved.keptFiles).toContainEqual({ path: screenshot, reason: 'linked' })
        expect(await vault.readText(screenshot)).not.toBeNull()
      })

      it('keeps a file linked with a different case', async () => {
        // Both directions: the object links the upper-cased name, and the lookup asks for the file in upper case against a lower-case link.
        const { vault, saved, screenshot } = await cleanupCase((path) => [path.toUpperCase()])
        expect(saved.keptFiles).toContainEqual({ path: screenshot, reason: 'linked' })
        expect(await vault.readText(screenshot)).not.toBeNull()
      })

      it('keeps a file whose name differs in case from the link that names it', async () => {
        const { vault, saved, screenshot } = await cleanupCase((path) => [path], (ask) => async (paths) => ask(paths.map((path) => path.toUpperCase())))
        expect(saved.keptFiles).toContainEqual({ path: screenshot, reason: 'linked' })
        expect(await vault.readText(screenshot)).not.toBeNull()
      })

      it('deletes a file when only a same-named file elsewhere is linked', async () => {
        const { vault, saved, screenshot } = await cleanupCase((path) => [`other/${path.split('/').at(-1)}`])
        expect(saved.keptFiles.map((file) => file.path)).not.toContain(screenshot)
        expect(await vault.readText(screenshot)).toBeNull()
      })

      it('keeps every file when the index cannot answer', async () => {
        const vault = await vaultWithQueue({ hash })
        const first = await firstClip()
        await persistBrowserClipImportPlan(first, vault.deps)
        vault.deps.fileLinkers = async () => { throw new Error('index rebuilding') }
        const saved = await persistBrowserClipImportPlan(await secondClip(), vault.deps)
        expect(saved.keptFiles.map((file) => file.reason)).toEqual(first.assets.map(() => 'unknown'))
        for (const asset of first.assets) expect(await vault.readText(asset.relativePath)).not.toBeNull()
      })
    })

    it('leaves a note of another source at the derived id alone and gives the clip a fresh note', async () => {
      const vault = await vaultWithQueue()
      const plan = await examplePlan()
      const theirs = serializeWorkspaceObject('note', { ...plan.note, body: 'Another page', sourceId: 'source_other_00000000' }, { preserveUnknownFrom: null })
      await mkdir(join(vault.root, 'note'), { recursive: true })
      await writeFile(join(vault.root, notePath), theirs)

      const saved = await persistBrowserClipImportPlan(plan, vault.deps)

      expect(saved.noteId).not.toBe(plan.note.id)
      expect(await vault.readText(notePath)).toBe(theirs)
      expect(await vault.readText(`note/${saved.noteId}.md`)).toContain(`sourceId = "${plan.source.id}"`)
    })
  })
})

describe('tellVaultWindowsOfReclip', () => {
  it.each([
    ['an extension re-clip', { noteId: 'note_1', reclipped: true as const }, undefined, [{ noteId: 'note_1' }]],
    ['an in-app browser re-clip (its window has the result)', { noteId: 'note_1', reclipped: true as const }, 'in-app-browser' as const, []],
    ['a new clip', { noteId: 'note_1' }, undefined, []],
  ])('%s', (_name, saved, origin, expected) => {
    const sent: Array<{ noteId: string }> = []
    tellVaultWindowsOfReclip(saved, origin, (event) => sent.push(event))
    expect(sent).toEqual(expected)
  })
})
