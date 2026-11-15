import { describe, expect, it } from 'vitest'
import { computedReadRoots, computedReadTestsFor, repoDirectories, scannedRoots, treeScanTestsFor, underScannedRoot } from './treeScanTests.mjs'

const directories = repoDirectories(['electron/main.ts', 'electron/indexService/worker.ts', 'src/config/catalog.json', 'ios/App/App/App/SceneDelegate.swift', 'README.md'])

describe('tree-scanning test selection', () => {
  it('lists every directory that holds a tracked file', () => {
    expect([...directories].sort()).toEqual(['electron', 'electron/indexService', 'ios', 'ios/App', 'ios/App/App', 'ios/App/App/App', 'src', 'src/config'])
  })

  it('takes the repo directories a walking test names and nothing from a test that walks no directory', () => {
    const walker = "const files = [...sourceFiles('electron'), ...sourceFiles(\"src\")]\nconst skip = 'out'"
    expect(scannedRoots(walker, directories)).toEqual(['electron', 'src'])
    expect(scannedRoots("readScannedFiles(['src/config/', 'ios/App/App/App'], options)", directories)).toEqual(['ios/App/App/App', 'src/config'])
    expect(scannedRoots("const main = readFileSync('electron/main.ts', 'utf8')\nconst dir = 'electron'", directories)).toEqual([])
    expect(scannedRoots("git(root, 'ls-files', 'src')", directories)).toEqual(['src'])
  })

  it('ignores a quoted word that only happens to name a repo directory', () => {
    const directories = repoDirectories(['assets/icon.png', 'config/app.json', 'components/locks/a.ts', 'electron/main.ts', 'src/app.ts', 'public/index.html', 'kinds/note.kind.toml'])
    const temp = [
      "readdirSync(folder)",
      "setupGit(source, ['config', 'user.name', 'local'])",
      "join(base, 'components')",
      "write('assets/attachments/chart.png', bytes)",
      "const skipped = new Set(['public'])",
    ].join('\n')
    expect(scannedRoots(temp, directories)).toEqual([])
    const tempWalk = `readdirSync(join(${'mkdtemp'}Sync(dir), 'components'))`
    expect(scannedRoots(tempWalk, directories)).toEqual([])
    expect(scannedRoots("readdirSync('kinds')", directories)).toEqual(['kinds'])
    expect(scannedRoots("const roots = ['src', 'electron']\nwalkRepoFiles(process.cwd(), roots, { skipDirNames: skipped })\nconst skipped = ['public']", directories)).toEqual(['electron', 'src'])
    expect(treeScanTestsFor(['config/app.json'], [{ path: 'electron/gitCommand.test.ts', text: temp }], directories)).toEqual([])
    expect(treeScanTestsFor(['kinds/note.kind.toml'], [{ path: 'src/tests/principleRatchets.test.ts', text: "readdirSync('kinds')" }], directories)).toEqual(['src/tests/principleRatchets.test.ts'])
  })

  it('selects a walking test for a new, moved or edited file under a directory it names', () => {
    const tests = [
      { path: 'src/tests/optionalStartupImports.test.ts', text: "readdirSync(dir)\nconst files = [...sourceFiles('electron'), ...sourceFiles('src')]" },
      { path: 'src/tests/iosGuard.test.ts', text: "readScannedFiles(['ios/App/App/App'], options)" },
      { path: 'src/tests/reader.test.ts', text: "readFileSync('electron/main.ts', 'utf8')" },
    ]
    expect(treeScanTestsFor(['electron/processStartTime.ts'], tests, directories)).toEqual(['src/tests/optionalStartupImports.test.ts'])
    expect(treeScanTestsFor(['ios/App/App/App/SceneDelegate.swift', 'src/config/catalog.json'], tests, directories)).toEqual(['src/tests/iosGuard.test.ts', 'src/tests/optionalStartupImports.test.ts'])
    expect(treeScanTestsFor(['docs/technical-guide.md', 'electronics/x.ts'], tests, directories)).toEqual([])
    expect(underScannedRoot('src', ['src'])).toBe(false)
  })

  it('selects a test that reads a computed path under a repo directory it names', () => {
    const read = "readFileSync(join(repoRoot, 'src/config', name), 'utf8')"
    expect(computedReadRoots(read, directories)).toEqual(['src/config'])
    expect(computedReadRoots("readFileSync(join(repoRoot, 'electron/main.ts'), 'utf8')", directories)).toEqual([])
    expect(computedReadRoots("readFileSync(join(root, 'components', name), 'utf8')", directories)).toEqual([])
    expect(computedReadRoots('readFileSync(`src/config/${file}`, "utf8")', directories)).toEqual(['src/config'])
    expect(computedReadRoots('readFileSync(`src/${folder}/file.ts`, "utf8")', directories)).toEqual([])
    const tempRead = `readFileSync(join(${'mkdtemp'}Sync(dir), 'src/config', name))`
    expect(computedReadRoots(tempRead, directories)).toEqual([])
    const tests = [{ path: 'src/tests/reader.test.ts', text: read }]
    expect(computedReadTestsFor(['src/config/new.json'], tests, directories)).toEqual(['src/tests/reader.test.ts'])
    expect(computedReadTestsFor(['electron/main.ts'], tests, directories)).toEqual([])
  })
})
