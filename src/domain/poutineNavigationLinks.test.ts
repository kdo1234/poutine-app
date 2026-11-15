import { describe, expect, it } from 'vitest'
import linkCases from '../../shared/contracts/links/cases.json' with { type: 'json' }
import { parsePoutineNavigationLink, poutineLinksHandledElsewhere } from './poutineNavigationLinks'

// L4: the same cases as PoutineDeepLinkTests (shared/contracts/links/cases.json).
type LinkWeb =
  | { type: 'object'; id: string; kind: string; vaultId: string | null }
  | { type: 'tasks'; filter: string | null }
  | { type: 'unknown' }

type LinkCase = { name: string; url: string; web: LinkWeb }

const cases = (linkCases as { cases: LinkCase[] }).cases

describe('parsePoutineNavigationLink', () => {
  it('has the cases the iOS capture twin runs', () => {
    expect(cases.length).toBeGreaterThanOrEqual(20)
  })

  for (const vector of cases) {
    it(vector.name, () => {
      const actual = parsePoutineNavigationLink(vector.url)
      if (vector.web.type === 'object') {
        expect(actual).toEqual({ type: 'object', id: vector.web.id, kind: vector.web.kind, vaultId: vector.web.vaultId })
      } else if (vector.web.type === 'tasks') {
        expect(actual).toEqual({ type: 'tasks', filter: vector.web.filter ?? undefined })
      } else {
        expect(actual).toEqual({ type: 'unknown', url: vector.url })
      }
    })
  }

  it('lists capture links as handled by the native capture surfaces, not this navigation route', () => {
    expect(poutineLinksHandledElsewhere.has('capture')).toBe(true)
  })
})
