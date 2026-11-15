// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { authoredCardTypes, cardTypes, conceptDomainKinds, exerciseCardTypes, reviewStates } from './packTypes'

describe('packTypes enums', () => {
  it('lists every concept domain kind used by curriculum.toml', () => {
    expect(conceptDomainKinds).toEqual([
      'math',
      'python',
      'pytorch',
      'model',
      'training',
      'inference',
      'posttraining',
      'project',
      'hardware',
      'software',
    ])
  })

  it('lists every review state', () => {
    expect(reviewStates).toEqual(['draft', 'checked', 'approved'])
  })

  it('lists every card type: the v8 set, then the v9 additions (design §11.1)', () => {
    expect(cardTypes).toEqual(['fact', 'name', 'formula', 'shape', 'code', 'predict', 'order', 'why', 'bug', 'picture', 'term', 'explain'])
  })

  it('term cards are generated, never authored; code and bug cards run an exercise', () => {
    expect(authoredCardTypes).not.toContain('term')
    expect(authoredCardTypes).not.toContain('explain')
    expect(authoredCardTypes).toHaveLength(cardTypes.length - 2)
    expect(exerciseCardTypes).toEqual(['code', 'bug'])
  })
})
