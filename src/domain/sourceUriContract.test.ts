import { describe, expect, it } from 'vitest'
import { canonicalizeSourceUri, sourceIdForWebUri } from './sources'
import sourceUriVectors from '../../shared/contracts/source-uri/cases.json' with { type: 'json' }

// RULE-1: the web source identity, shared with the iOS capture core (SourceUriIdentity,
// run against the same vectors by SourceUriIdentityTests), so one page is one source on every
// device and a re-clip lands on it.
type SourceUriCase = { name: string; uri: string; canonicalUri: string; sourceId: string }

const vectors = sourceUriVectors as { cases: SourceUriCase[] }

describe('web source identity vectors', () => {
  it('has the cases the Swift twin runs', () => {
    expect(vectors.cases.length).toBeGreaterThanOrEqual(20)
  })

  for (const vector of vectors.cases) {
    it(vector.name, () => {
      expect(canonicalizeSourceUri(vector.uri)).toBe(vector.canonicalUri)
      expect(sourceIdForWebUri(vector.uri)).toBe(vector.sourceId)
    })
  }
})
