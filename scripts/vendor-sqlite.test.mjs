import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { importAmalgamation, renameHeader } from './vendor-sqlite.mjs'
import { hostPlatform } from '../electron/platform/host.ts'
import { useTempDirs } from '../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const roots = []
function fixture() {
  const root = temp.make('vendor-sqlite-')
  roots.push(root)
  return root
}
afterEach(() => {
  while (roots.length) rmSync(roots.pop(), { recursive: true, force: true })
})

/** A zip of `folder`, with slash names, written without the platform zip program. */
function writeZip(zip, folder) {
  const script = [
    'import os, sys, zipfile',
    'dest, folder = sys.argv[1], sys.argv[2]',
    'root = os.path.dirname(folder)',
    'with zipfile.ZipFile(dest, "w") as zipped:',
    '    for dirpath, _, names in os.walk(folder):',
    '        for name in names:',
    '            full = os.path.join(dirpath, name)',
    "            zipped.write(full, os.path.relpath(full, root).replace(os.sep, '/'))",
  ].join('\n')
  const run = spawnSync(hostPlatform() === 'win32' ? 'python' : 'python3', ['-c', script, zip, folder], { encoding: 'utf8' })
  if (run.status !== 0) throw new Error(run.stderr || 'python zip failed')
}

const sourceId = '2031-01-02 03:04:05 0123456789abcdef'
const sqliteC = `#define SQLITE_SOURCE_ID      "${sourceId}"\nSQLITE_API int sqlite3_open(const char*);\nSQLITE_API int sqlite3_close(void*);\n`
const sha3 = (text) => createHash('sha3-256').update(text).digest('hex')

/** A small amalgamation zip (one folder with the three files) and a CSQLite folder pinned to an older one. */
function amalgamationFixture() {
  const root = fixture()
  const folder = join(root, 'download', 'sqlite-amalgamation-3999900')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'sqlite3.c'), sqliteC)
  writeFileSync(join(folder, 'sqlite3.h'), `#define SQLITE_VERSION        "3.99.9"\n#define SQLITE_SOURCE_ID      "${sourceId}"\n`)
  writeFileSync(join(folder, 'sqlite3ext.h'), '/* ext */\n')
  const zip = join(root, 'sqlite-amalgamation-3999900.zip')
  writeZip(zip, folder)
  const dir = join(root, 'CSQLite')
  mkdirSync(join(dir, 'include'), { recursive: true })
  writeFileSync(join(dir, 'sqlite3.c'), 'old\n')
  const oldPin = { version: '3.99.8', sourceId: 'old', url: 'old', sha3_256: { 'sqlite3.c': sha3('old\n') }, electron: '1.0.0', compileOptions: ['THREADSAFE=1'] }
  writeFileSync(join(dir, 'sqlite-version.json'), JSON.stringify(oldPin))
  return { zip, dir, oldPin }
}

describe('vendor-sqlite --import', () => {
  it('vendors a zip whose sqlite3.c has the published SHA3-256 and pins it', () => {
    const { zip, dir } = amalgamationFixture()
    importAmalgamation({ zip, publishedSha3: sha3(sqliteC), version: '3.99.9', electron: '99.1.2', dir })
    const pin = JSON.parse(readFileSync(join(dir, 'sqlite-version.json'), 'utf8'))
    expect(pin).toEqual({
      version: '3.99.9',
      sourceId,
      url: 'https://www.sqlite.org/2031/sqlite-amalgamation-3999900.zip',
      sha3_256: {
        'sqlite-amalgamation-3999900.zip': createHash('sha3-256').update(readFileSync(zip)).digest('hex'),
        'sqlite3.c': sha3(sqliteC),
        'include/sqlite3.h': sha3(readFileSync(join(dir, 'include/sqlite3.h'))),
        'sqlite3ext.h': sha3('/* ext */\n'),
      },
      electron: '99.1.2',
      compileOptions: ['THREADSAFE=1'],
    })
    expect(readFileSync(join(dir, 'sqlite3.c'), 'utf8')).toBe(sqliteC)
    expect(readFileSync(join(dir, 'include/poutine_sqlite3_rename.generated.h'), 'utf8')).toBe(renameHeader(sqliteC))
  })

  it.each([
    ['a sqlite3.c that is not the published one', { publishedSha3: '0'.repeat(64), version: '3.99.9' }, /sqlite3\.c SHA3-256 .*, published 0{64}/],
    ['a sqlite3.h of another version', { version: '3.99.7' }, /sqlite3\.h is version 3\.99\.9, expected 3\.99\.7/],
  ])('refuses %s and writes nothing', (_name, overrides, expected) => {
    const { zip, dir, oldPin } = amalgamationFixture()
    expect(() => importAmalgamation({ zip, publishedSha3: sha3(sqliteC), electron: '99.1.2', dir, ...overrides })).toThrow(expected)
    expect(JSON.parse(readFileSync(join(dir, 'sqlite-version.json'), 'utf8'))).toEqual(oldPin)
    expect(readFileSync(join(dir, 'sqlite3.c'), 'utf8')).toBe('old\n')
  })
})
