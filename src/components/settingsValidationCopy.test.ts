import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// SG1: one wording for a Settings failure: "Unable to <do the thing>." for a failed action, "Enter <the thing>." for a
// missing value; no warning glyph (StatusLine error already marks it) and no "Could not" / "It did not work".
const dir = __dirname
const files = readdirSync(dir).filter((name) => /^(Settings.*|.*Settings)\.tsx$/u.test(name) && !name.endsWith('.test.tsx'))

describe('Settings validation copy', () => {
  it('finds the Settings sources', () => {
    expect(files.length).toBeGreaterThan(15)
  })
  it.each([
    ['"Could not ..." (write "Unable to ...")', /['"`]Could not /u],
    ['"... could not be saved" (write "Unable to save ...")', /could not be (saved|read)\.?['"`]/u],
    ['a warning glyph in a message (StatusLine error marks it)', /⚠/u],
    ['"It did not work"', /It did not work/u],
  ])('has no %s', (_label, pattern) => {
    const offenders = files.filter((name) => pattern.test(readFileSync(join(dir, name), 'utf8')))
    expect(offenders).toEqual([])
  })
})
