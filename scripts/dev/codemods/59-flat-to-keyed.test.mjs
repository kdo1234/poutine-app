// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '59-flat-to-keyed.mjs')
const kinds = ['task', 'note', 'person', 'project', 'team']
let root

function project(files) {
  root = mkdtempSync(path.join(tmpdir(), 'flat-to-keyed-'))
  mkdirSync(path.join(root, 'kinds'))
  for (const kind of kinds) writeFileSync(path.join(root, 'kinds', `${kind}.kind.toml`), `kind = "${kind}"\n`)
  writeFileSync(path.join(root, 'tsconfig.app.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler', skipLibCheck: true }, include: ['src'] }))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    writeFileSync(path.join(root, name), text)
  }
}
const run = (...flags) => execFileSync(process.execPath, [script, '--root', root, ...flags], { encoding: 'utf8' })
const read = (name) => readFileSync(path.join(root, name), 'utf8')
const BAG = `export interface Bag {
  taskById: Map<string, number>
  noteById: Map<string, number>
  personById: Map<string, number>
  projectById: Map<string, number>
  other: string
}
`

afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = undefined })

describe('59-flat-to-keyed', () => {
  it('dry run writes nothing and reports the bag', () => {
    project({ 'src/bag.ts': BAG })
    expect(run('--template', '{kind}ById', '--key', 'byId')).toContain('bag declarations: 4 members')
    expect(read('src/bag.ts')).toBe(BAG)
  })

  it('makes a bag one member and rewrites reads', () => {
    project({
      'src/bag.ts': BAG,
      'src/read.ts': `import type { Bag } from './bag'\nexport const a = (b: Bag) => b.taskById.size\n`,
    })
    run('--template', '{kind}ById', '--key', 'byId', '--write')
    expect(read('src/bag.ts')).toContain('byId: {\n    task: Map<string, number>')
    expect(read('src/read.ts')).toContain('b.byId.task.size')
  })

  it('takes a capitalised template', () => {
    project({
      'src/bag.ts': `export interface Bag { openTaskPanel: () => void; openNotePanel: () => void; openPersonPanel: () => void; openProjectPanel: () => void }\n`,
      'src/read.ts': `import type { Bag } from './bag'\nexport const a = (b: Bag) => b.openNotePanel()\n`,
    })
    run('--template', 'open{Kind}Panel', '--key', 'openers', '--write')
    expect(read('src/read.ts')).toContain('b.openers.note()')
  })

  it('uses the map type, with Pick for a bag of some kinds', () => {
    project({
      'src/map.ts': `export type RecordsById = { task: Map<string, number>; note: Map<string, number>; person: Map<string, number>; project: Map<string, number>; team: Map<string, number> }\n`,
      'src/bag.ts': BAG,
    })
    run('--template', '{kind}ById', '--key', 'byId', '--map-type', 'RecordsById', '--map-module', 'src/map', '--dense-off', '--write')
    const bag = read('src/bag.ts')
    expect(bag).toContain("import type { RecordsById } from './map'")
    expect(bag).toContain("byId: Pick<RecordsById, 'task' | 'note' | 'person' | 'project'>")
  })

  it('makes a destructuring of a bag one local, rewrites references, and keeps a shorthand key for a narrow target', () => {
    project({
      'src/bag.ts': BAG,
      'src/use.ts': `import type { Bag } from './bag'
declare function narrow(input: { taskById: Map<string, number> }): void
export function use(b: Bag) {
  const { taskById, noteById, personById, projectById } = b
  narrow({ taskById })
  return [noteById, personById, projectById]
}
`,
    })
    run('--template', '{kind}ById', '--key', 'byId', '--write')
    const use = read('src/use.ts')
    expect(use).toContain('const { byId } = b')
    expect(use).toContain('narrow({ taskById: byId.task })')
    expect(use).toContain('return [byId.note, byId.person, byId.project]')
  })

  it('keeps local names when the key is taken in scope, and lists it', () => {
    project({
      'src/bag.ts': BAG,
      'src/use.ts': `import type { Bag } from './bag'
const byId = 1
export function use(b: Bag) {
  const { taskById, noteById, personById, projectById } = b
  return [byId, taskById, noteById, personById, projectById]
}
`,
    })
    const out = run('--template', '{kind}ById', '--key', 'byId', '--write')
    expect(out).toContain('destructuring keeps local names')
    expect(read('src/use.ts')).toContain('byId: { task: taskById')
  })

  it('collapses a literal of the same map to the map', () => {
    project({
      'src/bag.ts': BAG,
      'src/take.ts': `import type { Bag } from './bag'
declare function take(input: Bag): void
export function pass(b: Bag) {
  take({ taskById: b.taskById, noteById: b.noteById, personById: b.personById, projectById: b.projectById, other: '' })
}
`,
    })
    run('--template', '{kind}ById', '--key', 'byId', '--write')
    expect(read('src/take.ts')).toContain('byId: b.byId,')
    expect(read('src/take.ts')).not.toContain('task:')
  })

  it('lists a literal with no contextual type, a string naming a member and a vi.mock factory', () => {
    project({
      'src/bag.ts': BAG,
      'src/loose.ts': `export const loose = { taskById: new Map() }\nexport const name = 'noteById'\n`,
      'src/mock.ts': `declare const vi: { mock(path: string, make: () => unknown): void }\nvi.mock('./bag', () => ({ taskById: 1 }))\n`,
    })
    const out = run('--template', '{kind}ById', '--key', 'byId')
    expect(out).toContain('src/loose.ts:1 literal member taskById has no contextual type')
    expect(out).toContain("src/loose.ts:2 'noteById'")
    expect(out).toContain('src/mock.ts:2 taskById')
  })
})
