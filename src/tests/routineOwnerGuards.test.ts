// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { slashPath } from '../domain/vaultPathIdentity'
import { describe, expect, it } from 'vitest'
import ratchets from '../../config/principle-ratchets.json' with { type: 'json' }

const repoRoot = join(import.meta.dirname, '../..')

const localDateGetter = /\bget(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds)\b/gu
const exactCronStar = /\bpart\s*===\s*['"]\*['"]/gu
const runsOnWrite = /runsOnDeviceId\s*:/gu
const typeRhs = /^(?:string|number|boolean|undefined|null|any|unknown|never|void)(?:\s*[|&]\s*(?:string|number|boolean|undefined|null|any|unknown|never|void))*\s*[,;})]?/u

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}`)
  const open = source.indexOf('{', start)
  if (start < 0 || open < 0) return ''
  let depth = 0
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open, index + 1)
    }
  }
  return ''
}

/** Local `Date` getters inside `occurrenceSlotKey`. `getUTCFullYear` is not one. */
export function scheduleSlotKeyLocalClockCount(source: string): number {
  return [...functionBody(source, 'occurrenceSlotKey').matchAll(localDateGetter)].length
}

/** `part === '*'` treats only an exact star as unrestricted. `rangePart === '*'` does not count. */
export function cronStarExactOnlyCount(source: string): number {
  return [...source.matchAll(exactCronStar)].length
}

function isIdentChar(char: string | undefined): boolean {
  return Boolean(char && /[A-Za-z0-9_$]/u.test(char))
}

function skipMember(source: string, index: number): number {
  let cursor = index
  while (cursor >= 0 && /\s/u.test(source[cursor] ?? '')) cursor -= 1
  if (source[cursor] !== '.') return index
  cursor -= 1
  while (cursor >= 0 && isIdentChar(source[cursor])) cursor -= 1
  return cursor
}

/** True when this `setInterval(` is the right-hand side of an assign, return, or ternary arm. */
function isAssignedOrReturned(source: string, index: number): boolean {
  let cursor = skipMember(source, index - 1)
  while (cursor >= 0 && /\s/u.test(source[cursor] ?? '')) cursor -= 1
  if (source[cursor] === '=' && source[cursor - 1] !== '=' && source[cursor - 1] !== '!' && source[cursor - 1] !== '<' && source[cursor - 1] !== '>') return true
  if (source[cursor] === '?' || source[cursor] === ':') return true
  if (source[cursor] === '>' && source[cursor - 1] === '=') return true
  const word = source.slice(Math.max(0, cursor - 5), cursor + 1)
  return word.endsWith('return') && !isIdentChar(source[cursor - 6])
}

function isTypeSignature(source: string, openParen: number): boolean {
  const rest = source.slice(openParen + 1)
  return /^\s*\w+\s*:/u.test(rest)
}

function matchingParen(source: string, openParen: number): number {
  let depth = 0
  for (let index = openParen; index < source.length; index += 1) {
    const char = source[index]
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function hasUnref(source: string, closeParen: number): boolean {
  return /^\s*\.unref\s*\(/u.test(source.slice(closeParen + 1))
}

/**
 * Real `setInterval(` calls. Skips comments, strings, type signatures, `typeof setInterval`,
 * an assign or return (including a ternary arm), and `.unref()` even on a later line.
 */
export function unownedIntervalCount(source: string): number {
  let count = 0
  let index = 0
  let mode: 'code' | 'line' | 'block' | 'single' | 'double' | 'template' = 'code'
  while (index < source.length) {
    const char = source[index]
    const next = source[index + 1]
    if (mode === 'line') {
      if (char === '\n') mode = 'code'
      index += 1
      continue
    }
    if (mode === 'block') {
      if (char === '*' && next === '/') { mode = 'code'; index += 2; continue }
      index += 1
      continue
    }
    if (mode === 'single' || mode === 'double' || mode === 'template') {
      if (char === '\\') { index += 2; continue }
      const end = mode === 'single' ? "'" : mode === 'double' ? '"' : '`'
      if (char === end) mode = 'code'
      index += 1
      continue
    }
    if (char === '/' && next === '/') { mode = 'line'; index += 2; continue }
    if (char === '/' && next === '*') { mode = 'block'; index += 2; continue }
    if (char === "'") { mode = 'single'; index += 1; continue }
    if (char === '"') { mode = 'double'; index += 1; continue }
    if (char === '`') { mode = 'template'; index += 1; continue }
    if (source.startsWith('setInterval(', index)) {
      const before = source[index - 1]
      const typeofCall = source.slice(Math.max(0, index - 7), index) === 'typeof '
      const open = index + 'setInterval'.length
      if (!isIdentChar(before) && !typeofCall && !isTypeSignature(source, open) && !isAssignedOrReturned(source, index)) {
        const close = matchingParen(source, open)
        if (close < 0 || !hasUnref(source, close)) count += 1
      }
      index = open + 1
      continue
    }
    index += 1
  }
  return count
}

const runsOnAllowed = new Set([
  'src/domain/deviceAssignment.ts',
  'src/domain/routineCreation.ts',
  'src/components/TrackerMirrorSettings.tsx',
])

function isOrdinaryTest(rel: string): boolean {
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(rel)
}
/** An error passed down: `fieldErrors.runsOnDeviceId` on the right-hand side is not a write. */
const fieldErrorRhs = /^[\w.]*\bfieldErrors\.runsOnDeviceId\b/u

/** A `runsOnDeviceId:` value write. Type positions (`: string`) do not count. */
export function runsOnDeviceIdWriteCount(rel: string, source: string): number {
  if (isOrdinaryTest(rel) || runsOnAllowed.has(rel)) return 0
  let count = 0
  for (const match of source.matchAll(runsOnWrite)) {
    const rhs = source.slice((match.index ?? 0) + match[0].length).trimStart()
    if (typeRhs.test(rhs) || fieldErrorRhs.test(rhs)) continue
    count += 1
  }
  return count
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === 'DerivedData' || name === '.git') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}

function repoFiles(roots: string[], extension: RegExp): { rel: string; text: string }[] {
  return roots.flatMap((root) => walk(join(repoRoot, root)))
    .filter((path) => extension.test(path) && !path.includes('.generated.'))
    .map((path) => ({ rel: slashPath(path.slice(repoRoot.length + 1)), text: readFileSync(path, 'utf8') }))
}

const jsFiles = () => repoFiles(['src', 'electron', 'shared'], /\.(?:[cm]?[jt]sx?)$/u)
const productionAndHarness = () => jsFiles().filter((file) => !isOrdinaryTest(file.rel) || file.rel === 'src/test/liveTrackerHarness.ts' || file.rel === 'src/test/mirrorMemoryWorld.ts')

describe('routine owner guards', () => {
  it('schedule-slot-key-local-clock is 0', () => {
    const source = readFileSync(join(repoRoot, 'src/domain/routineCreation.ts'), 'utf8')
    const measured = scheduleSlotKeyLocalClockCount(source)
    expect(measured).toBe(0)
    expect(ratchets['schedule-slot-key-local-clock']).toBe(0)
    expect(scheduleSlotKeyLocalClockCount('function occurrenceSlotKey(d: Date) { return d.getUTCFullYear() }')).toBe(0)
    expect(scheduleSlotKeyLocalClockCount('function occurrenceSlotKey(d: Date) { return d.getFullYear() }')).toBe(1)
  })

  it('cron-star-exact-only is 0', () => {
    const source = readFileSync(join(repoRoot, 'src/domain/cron.ts'), 'utf8')
    expect(cronStarExactOnlyCount(source)).toBe(0)
    expect(ratchets['cron-star-exact-only']).toBe(0)
    expect(cronStarExactOnlyCount("const wildcard = part.startsWith('*')\nconst range = rangePart === '*'")).toBe(0)
    expect(cronStarExactOnlyCount("const wildcard = part === '*'")).toBe(1)
  })

  it('unowned-intervals is 0', () => {
    const hits = jsFiles()
      .filter((file) => !isOrdinaryTest(file.rel))
      .flatMap((file) => unownedIntervalCount(file.text) > 0 ? [file.rel] : [])
    expect(hits).toEqual([])
    expect(ratchets['unowned-intervals']).toBe(0)
    expect(unownedIntervalCount('// setInterval(() => {}, 1)\nconst id = setInterval(tick, 1)\nreturn setInterval(tick, 1)\ncond ? setInterval(a, 1) : setInterval(b, 1)\nsetInterval(() => {}, 1).unref()\nsetInterval(() => {\n}, 1).unref()\ntypeof setInterval\nsetInterval(handler: () => void, ms: number): unknown\n')).toBe(0)
    expect(unownedIntervalCount('setInterval(() => {}, 1)\n')).toBe(1)
    expect(unownedIntervalCount("const code = 'setInterval(() => {}, 1)'\n")).toBe(0)
  })

  it('runs-on-device-id-writes is 0', () => {
    const hits = productionAndHarness()
      .flatMap((file) => runsOnDeviceIdWriteCount(file.rel, file.text) > 0 ? [`${file.rel}:${runsOnDeviceIdWriteCount(file.rel, file.text)}`] : [])
    expect(hits).toEqual([])
    expect(ratchets['runs-on-device-id-writes']).toBe(0)
    expect(runsOnDeviceIdWriteCount('src/components/RoutineObjectPanel.tsx', "draft({ runsOnDeviceId: 'x' })")).toBe(1)
    expect(runsOnDeviceIdWriteCount('src/components/RoutineObjectPanel.tsx', "runsOnDeviceId: model.fieldErrors.runsOnDeviceId ?? ''")).toBe(0)
    expect(runsOnDeviceIdWriteCount('src/components/RoutineObjectPanel.tsx', 'runsOnDeviceId: fieldErrors.other')).toBe(1)
    expect(runsOnDeviceIdWriteCount('src/domain/types.ts', 'runsOnDeviceId?: string')).toBe(0)
    expect(runsOnDeviceIdWriteCount('src/domain/types.ts', 'runsOnDeviceId: string')).toBe(0)
    expect(runsOnDeviceIdWriteCount('src/domain/routineCreation.ts', 'runsOnDeviceId: input.runsOnDeviceId')).toBe(0)
  })
})

describe('the iPhone routine page is read-mostly (B14)', () => {
  const editingControls = /\b(?:SchemaFieldInput|ToggleInput|SelectInput|CheckboxInput|ModelPicker|RecurrencePicker|updateRoutineDraft|onChange=)/u
  const phoneBranch = (source: string): string => {
    const start = source.indexOf("if (getDeviceClass() === 'iphone')")
    return start < 0 ? '' : source.slice(start, source.indexOf('\n  return (\n    <ObjectPanelRenderer', start))
  }

  it('renders the routine rows and Run on Mac now, with no editing control', () => {
    const source = readFileSync(join(repoRoot, 'src/components/RoutineObjectPanel.tsx'), 'utf8')
    const branch = phoneBranch(source)
    expect(branch).toContain('routinePhoneSummaryRows')
    expect(branch).toContain('Run on Mac now')
    expect(branch).not.toMatch(editingControls)
    expect(phoneBranch("if (getDeviceClass() === 'iphone') {\n <SelectInput />\n}\n  return (\n    <ObjectPanelRenderer")).toMatch(editingControls)
  })
})
