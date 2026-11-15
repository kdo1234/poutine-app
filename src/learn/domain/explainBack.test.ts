// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { explainCardText, explainGrade, explainLearnRef, explainPrompt, parseExplainVerdict } from './explainBack'

const page = { title: 'Softmax', sentence: 'Turns scores into probabilities.', how: 'exp, then divide by the total.', keyPoints: ['Exponentiate, then divide', 'Largest gets most'] }

describe('explainPrompt', () => {
  it('contains the key points, the explanation and the JSON shape', () => {
    const prompt = explainPrompt(page, 'You exponentiate each score and normalize.')
    expect(prompt).toContain('1. Exponentiate, then divide')
    expect(prompt).toContain('2. Largest gets most')
    expect(prompt).toContain('You exponentiate each score and normalize.')
    expect(prompt).toContain('{"covered": [true, true], "correction": ""}')
  })
})

describe('parseExplainVerdict', () => {
  it('reads the JSON even with text around it', () => {
    expect(parseExplainVerdict('Sure! {"covered": [true, false], "correction": "Not a max."} done', 2)).toEqual({ covered: [true, false], correction: 'Not a max.' })
  })

  it('rejects replies that do not match the key points', () => {
    expect(parseExplainVerdict('no json here', 2)).toBeNull()
    expect(parseExplainVerdict('{"covered": [true]}', 2)).toBeNull()
    expect(parseExplainVerdict('{"covered": ["yes", "no"]}', 2)).toBeNull()
    expect(parseExplainVerdict('{broken', 2)).toBeNull()
  })
})

describe('explainGrade', () => {
  it('maps coverage to a review grade', () => {
    expect(explainGrade([true, true, true])).toBe('easy')
    expect(explainGrade([true, true, true], 'A fix.')).toBe('good')
    expect(explainGrade([true, true, false])).toBe('good')
    expect(explainGrade([true, false, false])).toBe('hard')
    expect(explainGrade([false, false])).toBe('again')
  })
})

describe('explain card', () => {
  it('has the prompt on the front and the points plus your explanation on the back', () => {
    const card = explainCardText('Softmax', ['A', 'B'], ' It normalizes. ')
    expect(card.front).toBe('In two sentences, explain: Softmax.')
    expect(card.back).toBe('- A\n- B\n\nYour last explanation: It normalizes.')
    expect(explainLearnRef('softmax')).toBe('softmax#explain')
  })
})
