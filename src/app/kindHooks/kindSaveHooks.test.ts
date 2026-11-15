// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { KindSaveHooks } from './kindSaveHooks'

describe('declared means required, undeclared means forbidden', () => {
  it('compiles only as declared (checked by tsc)', () => {
    // @ts-expect-error study declares no hook, so a hook is forbidden.
    const forbidden: KindSaveHooks<'study', object> = { isValid: () => true }
    // @ts-expect-error team declares isValid, so it is required.
    const missing: KindSaveHooks<'team', object> = {}
    const declared: KindSaveHooks<'team', object> = { isValid: () => true }
    expect(Object.keys({ ...forbidden, ...missing, ...declared })).toEqual(['isValid'])
  })
})
