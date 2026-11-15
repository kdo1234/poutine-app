import { describe, expect, it } from 'vitest'
import { moveOntoClock } from './43a-learn-clock.mjs'

describe('43a-learn-clock codemod', () => {
  it('moves Learn reads onto learnDayKey and the clock owner, merging and dropping imports', () => {
    const source = [
      "import { addDaysToDateKey, localDateKey } from '../../domain/dateKeys'",
      "import { isLeechCard } from '../../domain/cardScheduling'",
      '',
      'const today = localDateKey(new Date())',
      'const at = new Date().toISOString()',
      'const ms = Date.now()',
      '',
    ].join('\n')
    expect(moveOntoClock(source, 'src/learn/components/A.tsx', { learn: true }).text).toBe([
      "import { addDaysToDateKey, nowDate, nowMs } from '../../domain/dateKeys'",
      "import { isLeechCard, learnDayKey } from '../../domain/cardScheduling'",
      '',
      'const today = learnDayKey()',
      'const at = nowDate().toISOString()',
      'const ms = nowMs()',
      '',
    ].join('\n'))
  })

  it('adds an import after the last one, and skips a file that already uses a new name', () => {
    const source = "import { x } from './x'\n\nconst at = new Date()\n"
    expect(moveOntoClock(source, 'src/app/a.ts').text).toBe("import { x } from './x'\nimport { nowDate } from '../domain/dateKeys'\n\nconst at = nowDate()\n")
    expect(moveOntoClock("const nowMs = 1\nconst at = new Date()\n", 'src/app/a.ts')).toEqual({ skipped: ['nowMs'] })
    expect(moveOntoClock("deps.nowMs: () => Date.now()\nconst d = { nowMs: () => Date.now() }\n", 'src/app/a.ts').text)
      .toBe("import { nowMs } from '../domain/dateKeys'\ndeps.nowMs: () => nowMs()\nconst d = { nowMs: () => nowMs() }\n")
  })

  it('only drops the argument of localDateKey(new Date()) with --date-key-default', () => {
    const source = 'const today = localDateKey(new Date())\nconst at = new Date()\n'
    expect(moveOntoClock(source, 'src/app/a.ts', { dateKeyDefault: true }).text).toBe('const today = localDateKey()\nconst at = new Date()\n')
  })
})
