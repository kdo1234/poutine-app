import { spawnSync } from 'node:child_process'
import { gitBin } from './gitBin.mjs'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { measuredConcernChecks } from '../check-concern-owners.mjs'
import { measureSteps, measuredChanges } from '../ratchets-measure.mjs'
import { classifyPinRaises, pinBaseRev, pinChanges, pinRedefined, readPinFiles, readPinFilesAt, snapshotSubject, strictPinRaises } from './ratchetPins.mjs'
import { useTempDirs } from '../../src/test/tempDirs.ts'

const temp = useTempDirs('poutine-', { until: 'all' })

const policy = { size: ['app-shell-inner-lines'] }
const concernPolicy = { warnOnRise: ['line-split'] }
const before = {
  principle: { $comment: 'c', 'app-shell-inner-lines': 1389, 'import-cycles': 45 },
  policy,
  concerns: { checks: { 'line-split': { 'a.ts': 1 }, 'text-fold': { 'a.ts': 3 } } },
  concernPolicy,
}

describe('strictPinRaises', () => {
  it('passes lowered strict pins and raised size pins', () => {
    const after = {
      ...before,
      principle: { ...before.principle, 'app-shell-inner-lines': 1500, 'import-cycles': 40, 'new-gap': 3 },
      concerns: { checks: { 'line-split': { 'a.ts': 4, 'b.ts': 2 }, 'text-fold': { 'a.ts': 2 } } },
    }
    expect(strictPinRaises(before, after)).toEqual([])
  })

  it('fails a raised strict pin in every pin file with a message saying to fix the code', () => {
    const after = {
      ...before,
      principle: { ...before.principle, 'import-cycles': 46 },
      concerns: { checks: { 'line-split': { 'a.ts': 1 }, 'text-fold': { 'a.ts': 4 } } },
    }
    const raises = strictPinRaises(before, after)
    expect(raises.map((r) => r.split(':')[0])).toEqual([
      'config/principle-ratchets.json import-cycles',
      'config/concern-owner-allowlist.json text-fold a.ts',
    ])
    for (const r of raises) expect(r).toMatch(/strict pin raised from \d+ to \d+\. Fix the code instead/)
  })

  it('fails a strict name moved into size, or a concern moved into warnOnRise, unless this diff says why', () => {
    const moved = {
      ...before,
      policy: { size: ['app-shell-inner-lines', 'import-cycles'] },
      principle: { ...before.principle, 'import-cycles': 90 },
      concernPolicy: { warnOnRise: ['line-split', 'text-fold'] },
      concerns: { checks: { 'line-split': { 'a.ts': 1 }, 'text-fold': { 'a.ts': 9 } } },
    }
    const denied = strictPinRaises(before, moved)
    expect(denied.some((line) => line.includes('import-cycles') && line.includes('sizeMoveReasons'))).toBe(true)
    expect(denied.some((line) => line.includes('text-fold') && line.includes('warnMoveReasons'))).toBe(true)
    const explained = {
      ...moved,
      policy: { ...moved.policy, sizeMoveReasons: { 'import-cycles': 'it counts lines now, not violations' } },
      concernPolicy: { ...moved.concernPolicy, warnMoveReasons: { 'text-fold': 'style count, not a violation' } },
    }
    expect(strictPinRaises(before, explained)).toEqual([])
    const stale = {
      ...explained,
      policy: { ...explained.policy, sizeMoveReasons: { 'import-cycles': 'it counts lines now, not violations' } },
    }
    const already = { ...before, policy: { ...before.policy, sizeMoveReasons: { 'import-cycles': 'it counts lines now, not violations' } } }
    expect(strictPinRaises(already, stale).some((line) => line.includes('import-cycles'))).toBe(true)
  })

  it('skips a pin file that HEAD does not have', () => {
    expect(strictPinRaises({}, { ...before, principle: { a: 9 } })).toEqual([])
  })
})

describe('pinChanges', () => {
  it('prints one line per changed, added or removed pin, nested keys joined', () => {
    expect(pinChanges('f.json', { $comment: 'a', x: 1, files: { 'a.ts': 3, 'b.ts': 2 } }, { $comment: 'b', x: 1, files: { 'a.ts': 4, 'c.ts': 1 } })).toEqual([
      'f.json files a.ts: 3 -> 4',
      'f.json files b.ts: 2 -> (none)',
      'f.json files c.ts: (none) -> 1',
    ])
  })
})

describe('ratchets:measure', () => {
  it('measures the principle ratchets and the concern allowlist in their measure modes', () => {
    expect(measureSteps.map((s) => [s.args.join(' '), s.env?.UPDATE_RATCHETS ?? null])).toEqual([
      ['node_modules/vitest/vitest.mjs run src/tests/principleRatchets.test.ts src/tests/kindBranchGuard.test.ts src/tests/sourceReadingTestsPolicy.test.ts', '1'],
      ['scripts/check-concern-owners.mjs --measure', null],
    ])
  })

  it('names each changed pin with its file', () => {
    expect(measuredChanges({ principle: { a: 1 }, duplication: { files: { 'x.ts': 5 } } }, { principle: { a: 2 }, duplication: { files: { 'x.ts': 5 } } }))
      .toEqual(['config/principle-ratchets.json a: 1 -> 2'])
  })
})

describe('measure modes', () => {
  it('concern-owners --measure lowers strict pins, never raises or adds one, and measures warn-only concerns', () => {
    const measured = { 'line-split': { 'a.ts': 5, 'new.ts': 2 }, 'text-fold': { 'a.ts': 3, 'b.ts': 9, 'c.ts': 1 } }
    const allowlist = { checks: { 'line-split': { 'a.ts': 3 }, 'text-fold': { 'a.ts': 4, 'b.ts': 2, 'gone.ts': 1 }, 'accelerator-unique': { editorScoped: { x: 'why' } } } }
    expect(measuredConcernChecks(measured, allowlist, { warnOnRise: ['line-split'] })).toEqual({
      'line-split': { 'a.ts': 5, 'new.ts': 2 },
      'text-fold': { 'a.ts': 3, 'b.ts': 2 },
      'accelerator-unique': { editorScoped: { x: 'why' } },
    })
  })
})

describe('the commit hook way: a snapshot commit on the branch tip', () => {
  const measure = (name, pattern) => `const x = {\n    '${name}': sumHits(prod, ${pattern}),\n}\n`
  const setup = () => {
    const repo = temp.make('ratchet-pins-')
    const git = (...args) => spawnSync(gitBin, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
    const write = (file, text) => { mkdirSync(join(repo, file, '..'), { recursive: true }); writeFileSync(join(repo, file), text) }
    git('init', '-q')
    write('config/principle-ratchets.json', JSON.stringify({ 'locale-compare': 5 }))
    write('src/tests/principleRatchets.test.ts', measure('locale-compare', '/a/u'))
    git('add', '.'); git('commit', '-q', '-m', 'base')
    return { repo, git, write, rm: () => rmSync(repo, { recursive: true, force: true }) }
  }

  it('compares against the branch tip, not the snapshot itself, and fails a planted strict rise', () => {
    const { repo, git, write, rm } = setup()
    try {
      write('config/principle-ratchets.json', JSON.stringify({ 'locale-compare': 9 }))
      git('add', '.'); git('commit', '-q', '-m', `${snapshotSubject} (gate --staged)`)
      expect(pinBaseRev(repo)).toBe('HEAD^')
      const rev = pinBaseRev(repo)
      const raises = strictPinRaises(readPinFilesAt(repo, rev), readPinFiles(repo), pinRedefined(repo, rev))
      expect(raises).toHaveLength(1)
      expect(raises[0]).toContain('raised from 5 to 9')
      // reading HEAD, as the gate did before, sees the snapshot as its own baseline and finds nothing
      expect(strictPinRaises(readPinFilesAt(repo), readPinFiles(repo))).toEqual([])
    } finally { rm() }
  })

  it('allows a rise only when the ratchet measure changed in the same diff, and says so', () => {
    const { repo, git, write, rm } = setup()
    try {
      write('config/principle-ratchets.json', JSON.stringify({ 'locale-compare': 9 }))
      write('src/tests/principleRatchets.test.ts', measure('locale-compare', '/a|b/u'))
      git('add', '.'); git('commit', '-q', '-m', `${snapshotSubject} (gate --staged)`)
      const rev = pinBaseRev(repo)
      const result = classifyPinRaises(readPinFilesAt(repo, rev), readPinFiles(repo), pinRedefined(repo, rev))
      expect(result.raises).toEqual([])
      expect(result.allowed[0]).toContain('definition changed in the same diff')
    } finally { rm() }
  })

  it('an ordinary checkout compares with HEAD', () => {
    const { repo, rm } = setup()
    try { expect(pinBaseRev(repo)).toBe('HEAD') } finally { rm() }
  })
})
