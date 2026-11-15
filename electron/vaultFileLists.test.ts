import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { osTime, osTimeIso } from '../src/domain/gitAndOsTime'
import { useTempDirs } from '../src/test/tempDirs'
import { listJsonFiles, walkSessionFiles } from './vaultFileLists'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-vault-lists-', { until: 'all' })

describe('vault file lists', () => {
  it('lists json files and skips a missing directory', async () => {
    const root = temp.make('json')
    writeFileSync(join(root, 'a.json'), '{}\n')
    writeFileSync(join(root, 'skip.md'), 'no\n')
    mkdirSync(join(root, 'sub'))
    const listed = await listJsonFiles(root)
    expect(listed.map((file) => file.path)).toEqual([join(root, 'a.json')])
    expect(listed[0]?.updatedAt).toBe(osTimeIso(osTime(statSync(join(root, 'a.json')).mtime)))
    await expect(listJsonFiles(join(root, 'missing'))).resolves.toEqual([])
  })

  it('walks session files and skips dot directories', async () => {
    const root = temp.make('walk')
    mkdirSync(join(root, '.hidden'))
    writeFileSync(join(root, '.hidden', 'secret.md'), 'x')
    mkdirSync(join(root, 'note'))
    writeFileSync(join(root, 'note', 'a.md'), 'x')
    writeFileSync(join(root, 'page.toml'), 'x')
    writeFileSync(join(root, 'skip.json'), 'x')
    const files = (await walkSessionFiles(root)).sort()
    expect(files).toEqual([join(root, 'note', 'a.md'), join(root, 'page.toml')].sort())
  })
})
