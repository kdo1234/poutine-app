import { describe, expect, it } from 'vitest'
import { profanityFindings } from './run-alex-prose-check.mjs'

describe('prose profanity check', () => {
  it('flags real profanity', () => {
    expect(profanityFindings('docs/a.md', 'What the fuck is this.').map((finding) => finding.word)).toEqual(['fuck'])
  })

  it('does not flag ordinary words the profanity list over-rates', () => {
    expect(profanityFindings('docs/a.md', 'The merge keeps the winner and archives the loser. Two losers.')).toEqual([])
  })

  it('runs no wording rules: only profanity counts', () => {
    expect(profanityFindings('docs/a.md', 'He is a fireman, and she is the chairman.')).toEqual([])
  })
})
