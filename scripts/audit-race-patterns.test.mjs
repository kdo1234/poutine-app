import { describe, expect, it } from 'vitest'
import { useEffectBodies } from './audit-race-patterns.mjs'

describe('audit-race-patterns', () => {
  it('does not let an apostrophe in a comment swallow the next function', () => {
    const text = [
      'useEffect(() => {',
      "  // the window's set",
      '  void save()',
      '}, [])',
      "function later() { setNotice('x') }",
      '',
    ].join('\n')
    const bodies = useEffectBodies(text)
    expect(bodies).toHaveLength(1)
    expect(bodies[0].body).not.toContain('setNotice')
    expect(bodies[0].body).toContain('void save()')
  })
})
