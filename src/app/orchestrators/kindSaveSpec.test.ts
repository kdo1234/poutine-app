// @vitest-environment node
import { shownAppError } from '../../test/shownAppError'
import { describe, expect, it } from 'vitest'
import { assembleKindSaveSpec, defaultKindSaveSpec } from './kindSaveSpec'

const reads = { records: [], draftField: (_key: string, _field: string, fallback: unknown) => fallback }

describe('a kind save spec', () => {
  it('no hooks: the default error text names the kind', () => {
    const spec = defaultKindSaveSpec('study', reads)
    expect(spec.saveErrorEntry('study/a.toml', new Error('disk full'))).toEqual(shownAppError({ path: 'study/a.toml', message: 'disk full' }))
  })
  it('no hooks: a blank record keeps the panel id', () => {
    expect(defaultKindSaveSpec('study', reads).blankRecord('study_a')).toMatchObject({ id: 'study_a' })
  })
  it('a declared hook replaces the default, and gets the context last', () => {
    const context = { ok: false }
    const spec = assembleKindSaveSpec('team', { isValid: (_record: unknown, ctx: { ok: boolean }) => ctx.ok }, context, reads)
    expect(spec.isValid(defaultKindSaveSpec('team', reads).blankRecord('team_a'))).toBe(false)
  })
})
