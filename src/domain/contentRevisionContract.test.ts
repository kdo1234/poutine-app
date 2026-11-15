import { describe, expect, it } from 'vitest'
import vectors from '../../shared/contracts/content-revision/cases.json' with { type: 'json' }
import { contentRevision } from './contentRevision'

// RULE-1: the iOS write queue compares the renderer's expectedRevision with the file on disk
// using its Swift twin (VaultContentRevision); both run these vectors.
describe('contentRevision shared vectors', () => {
  it.each(vectors.cases.map((vector) => [vector.name, vector] as const))('%s', (_name, vector) => {
    expect(contentRevision(vector.text)).toBe(vector.revision)
  })
})
