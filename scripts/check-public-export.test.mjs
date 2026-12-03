import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { useTempDirs } from '../src/test/tempDirs'
import { ownerInitial, publicExportProblems, runLayout } from './check-public-export.mjs'

const temp = useTempDirs('check-public-export-')
const initial = 'K'
const config = { excludes: ['private'], pending: ['hook'] }
// Built in pieces so this file does not itself contain the owner's home path.
const appsFolder = ['My', 'Apps'].join('')
const home = ['/Users', 'k'].join('/')
// Built in pieces so this file names no team id the check would refuse.
const team = ['ABCDE', '12345'].join('')

function tree(files) {
  const root = temp.make()
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), body)
  }
  return root
}

describe('ownerInitial', () => {
  it.each([`a rule (${initial} 2026-10-31)`, `${initial}, 2026-11-01`, `${initial}'s rule`, `${initial} decided it`, `ask ${initial} first`, `a thing for ${initial} to publish`, `Decisions for ${initial}`])('names %s', (line) => {
    expect(ownerInitial.test(line)).toBe(true)
  })
  it.each(['X is (M, K) and W is (K, N)', 'a table of K vectors', 'Q, K and V', 'top-K sampling', 'the K/V cache', 'Ask for a review'])('lets %s through', (line) => {
    expect(ownerInitial.test(line)).toBe(false)
  })
  it.each([
    `${initial} creates the profile`,
    `${initial} uploads the build`,
    `${initial} went ahead`,
    `${initial} left it warn-only`,
    `${initial} ruling 2026-10-31`,
    `${initial} swaps the hook`,
    `printed for ${initial}.`,
  ])('names %s', (line) => {
    expect(ownerInitial.test(line)).toBe(true)
  })
})

describe('runLayout', () => {
  it.each([appsFolder, `${home}/Documents`])('names %s', (line) => {
    expect(runLayout.test(line)).toBe(true)
  })
  it.each(['a run of the app', 'poutine-run', 'poutine-slot-a', 'my apps', '/Users/example'])('lets %s through', (line) => {
    expect(runLayout.test(line)).toBe(false)
  })
})

describe('publicExportProblems', () => {
  it('names the file and line of an initial in a kept file, not in an excluded or unread one', () => {
    const root = tree({ 'src/a.ts': `ok\n// (${initial} 2026-10-31) reason\n`, 'private/b.md': `${initial}'s plan\n`, 'packs/c.md': `${initial}'s matrix\n` })
    expect(publicExportProblems(root, config, { exported: true }).problems).toEqual(["src/a.ts:2: the owner's initial used as a name"])
  })

  it('warns, not fails, for a pending file', () => {
    const root = tree({ hook: `# ${initial} installs it\n${home}/hook\n` })
    expect(publicExportProblems(root, config, { exported: true })).toEqual({
      problems: [],
      warnings: ["hook:1: the owner's initial used as a name", "hook:2: the owner's home path"],
    })
  })

  it("names the owner's home path, not the run folder names, and not in an excluded file", () => {
    const root = tree({
      'src/a.ts': `see ${home}/Documents\n`,
      'docs/b.md': `${appsFolder}\n`,
      'docs/c.md': 'the run folder poutine-run and poutine-slot-a\n',
      'private/d.md': `${appsFolder}\n`,
    })
    const files = ['src/a.ts', 'docs/b.md', 'docs/c.md', 'private/d.md']
    expect(publicExportProblems(root, config, { exported: false, files }).problems.sort()).toEqual([
      "docs/b.md:1: the owner's home path",
      "src/a.ts:1: the owner's home path",
    ])
  })

  it.each([false, true])('fails on a team id set or team-prefixed in any file it reads (export: %s), never the placeholder', (exported) => {
    const root = tree({
      'ios/App.xcodeproj/project.pbxproj': `a = 1;\n\t\tDEVELOPMENT_TEAM = ${team};\n`,
      'mac/a.entitlements': `<string>${team}.com.poutine.desktop.share</string>\n`,
      'ios/App/Signing.local.xcconfig.example': 'DEVELOPMENT_TEAM = YOURTEAMID\n',
      'mac/b.entitlements': '<string>$(TeamIdentifierPrefix)com.poutine.desktop.share</string>\n',
      'private/c.pbxproj': `DEVELOPMENT_TEAM = ${team};\n`,
    })
    const files = exported ? undefined : ['ios/App.xcodeproj/project.pbxproj', 'mac/a.entitlements', 'ios/App/Signing.local.xcconfig.example', 'mac/b.entitlements', 'private/c.pbxproj']
    const { problems } = publicExportProblems(root, config, { exported, files })
    expect(problems.map((p) => p.split(': move it')[0]).sort()).toEqual([
      'ios/App.xcodeproj/project.pbxproj:2: DEVELOPMENT_TEAM is set to a team id',
      'mac/a.entitlements:1: a team-prefixed identifier names a team id',
    ])
    expect(problems.every((p) => p.includes('ios/App/Signing.local.xcconfig'))).toBe(true)
  })

  it("fails, without printing it, on this checkout's own team id in any text file", () => {
    const root = tree({ 'src/a.ts': `const g = '${team}'\n`, 'private/b.md': `${team}\n` })
    const { problems } = publicExportProblems(root, config, { exported: true, teamIds: [team] })
    expect(problems.map((p) => p.split(': move it')[0])).toEqual(["src/a.ts:1: this checkout's Apple team id"])
    expect(problems.join()).not.toContain(team)
    expect(publicExportProblems(root, config, { exported: true }).problems).toEqual([])
  })
})

describe('the commit hook is exported, and the export check holds it to the same rules', () => {
  const real = JSON.parse(readFileSync(join(import.meta.dirname, '../config/public-export.json'), 'utf8'))
  const hook = 'scripts/git-hooks/commit_msg.py'
  const body = `# ${initial} decided it\nDEFAULT=${home}/Documents/${appsFolder}\n`

  it('ships the hook in the real config, which has no pending file', () => {
    expect(real.excludes).not.toContain(hook)
    expect(real.pending).toEqual([])
  })

  it('passes the real hook, and fails a hook that holds private paths', () => {
    const repoHook = readFileSync(join(import.meta.dirname, '..', hook), 'utf8')
    expect(publicExportProblems(tree({ [hook]: repoHook }), real, { exported: true })).toEqual({ problems: [], warnings: [] })
    expect(publicExportProblems(tree({ [hook]: body, 'src/a.ts': 'ok\n' }), real, { exported: true }).problems).toEqual([`${hook}:1: the owner's initial used as a name`, `${hook}:2: the owner's home path`])
  })
})
