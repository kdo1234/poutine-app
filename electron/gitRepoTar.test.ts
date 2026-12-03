import { lstatSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { Header } from 'tar'
import { afterAll, describe, expect, it } from 'vitest'
import corpus from '../shared/contracts/hostile-backups/cases.json' with { type: 'json' }
import { gitRepoTar, gitRepoTarEntriesRefusal } from './gitRepoTar'
import { openExclusiveOwnerWriteStream } from './atomicWrite'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

type CorpusEntry = { path: string; type: string; text?: string; link?: string }

const headerTypes: Record<string, 'File' | 'Directory' | 'SymbolicLink' | 'Link' | 'FIFO'> = { file: 'File', directory: 'Directory', symlink: 'SymbolicLink', hardlink: 'Link', fifo: 'FIFO' }
const refusals: Record<string, RegExp> = {
  outside: /outside \.git/u,
  type: /not a file or folder/u,
  symlink: /symbolic link/u,
  reserved: /Windows reserves/u,
  case: /differ only by case/u,
}

/** The corpus case as a gzipped tar: one ustar header per entry, its bytes, then two zero blocks. */
function corpusArchive(entries: readonly CorpusEntry[]): Buffer {
  const blocks = entries.flatMap((entry) => {
    const body = Buffer.from(entry.text ?? '', 'utf8')
    const header = new Header({ path: entry.path, type: headerTypes[entry.type], size: body.length, mode: entry.type === 'directory' ? 0o755 : 0o644, mtime: new Date(0), linkpath: entry.link ?? '' })
    if (header.encode()) throw new Error(`corpus path needs pax: ${entry.path}`)
    return [header.block ?? Buffer.alloc(0), body, Buffer.alloc((512 - (body.length % 512)) % 512)]
  })
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]))
}

const scratch = temp.make('poutine-hostile-backups-')
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

describe('the hostile-backup corpus (R13, shared/contracts/hostile-backups/cases.json)', () => {
  it.each(corpus.cases.map((entry, index) => ({ ...entry, index })))('$name: $expect', async ({ entries, expect: outcome, index }) => {
    const tgz = join(scratch, `case-${index}.tgz`)
    writeFileSync(tgz, corpusArchive(entries))
    const listed = await gitRepoTar.list(tgz)
    expect(listed.map((entry) => entry.path)).toEqual(entries.map((entry) => entry.path))
    const refusal = gitRepoTarEntriesRefusal(listed)
    if (outcome in refusals) {
      expect(refusal).toMatch(refusals[outcome] as RegExp)
      return
    }
    expect(refusal).toBeNull()
    const destination = join(scratch, `case-${index}`)
    mkdirSync(destination)
    expect(outcome).toBe('unpacks')
    await gitRepoTar.extract(tgz, destination)
    for (const entry of entries) expect(lstatSync(join(destination, entry.path)).isSymbolicLink(), entry.path).toBe(false)
  })

  it('names the refusal of an empty archive', () => {
    expect(gitRepoTarEntriesRefusal([])).toBe('Archive is empty.')
  })
})

describe('gitRepoTar (R13)', () => {
  it('writes .git as portable ustar that it lists and unpacks back', async () => {
    const root = join(scratch, 'vault')
    const heads = join(root, '.git', 'refs', 'heads')
    mkdirSync(heads, { recursive: true })
    writeFileSync(join(heads, 'main'), 'abc\n')
    const tgz = join(scratch, 'vault.tgz')
    await gitRepoTar.create(root, openExclusiveOwnerWriteStream(tgz))
    if (process.platform !== 'win32') expect(statSync(tgz).mode & 0o777).toBe(0o600)
    const size = statSync(tgz).size
    expect(() => openExclusiveOwnerWriteStream(tgz)).toThrow(/exist/iu)
    expect(statSync(tgz).size).toBe(size)
    const listed = await gitRepoTar.list(tgz)
    expect(listed).toEqual(expect.arrayContaining([{ path: '.git/', type: 'Directory' }, { path: '.git/refs/heads/main', type: 'File' }]))
    expect(gitRepoTarEntriesRefusal(listed)).toBeNull()
    const destination = join(scratch, 'vault-unpacked')
    mkdirSync(destination)
    await gitRepoTar.extract(tgz, destination)
    expect(lstatSync(join(destination, '.git', 'refs', 'heads', 'main')).size).toBe(4)
  })

  it('stops when its signal aborts', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(gitRepoTar.list(join(scratch, 'case-0.tgz'), controller.signal)).rejects.toThrow(/abort/iu)
  })
})
