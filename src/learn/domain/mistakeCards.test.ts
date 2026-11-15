// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { MAX_LAST_WRONG_ANSWER, MISTAKE_SNIPPET_LINES, answerMistakeCard, exerciseMistakeCard, lastWrongAnswerFields } from './mistakeCards'

describe('exerciseMistakeCard', () => {
  it('shows your code on the front and the explanation plus fix on the back', () => {
    const card = exerciseMistakeCard({
      title: 'Dot product',
      exerciseId: 'vector-dot',
      code: 'def dot(q, k):\n    return q * k\n',
      explanation: 'A dot product is one number, not a vector.',
      fix: 'Add `.sum()`.',
    })
    expect(card.front).toContain('Dot product · vector-dot')
    expect(card.front).toContain('```python\ndef dot(q, k):\n    return q * k\n```')
    expect(card.back).toBe('A dot product is one number, not a vector.\n\nTry: Add `.sum()`.')
  })

  it('cuts long code', () => {
    const code = Array.from({ length: MISTAKE_SNIPPET_LINES + 3 }, (_, i) => `x${i} = ${i}`).join('\n')
    const card = exerciseMistakeCard({ title: 'T', exerciseId: 'e', code, explanation: 'x' })
    expect(card.front).toContain('# …')
    expect(card.front).not.toContain(`x${MISTAKE_SNIPPET_LINES + 1} =`)
  })
})

describe('answerMistakeCard', () => {
  it('keeps the question and your wrong answer on the front', () => {
    const card = answerMistakeCard({ question: 'What shape is the output?', yourAnswer: '(B, T)', correct: '(B, T, V)' })
    expect(card.front).toContain('What shape is the output?')
    expect(card.front).toContain('You answered: (B, T).')
    expect(card.back).toBe('(B, T, V)')
  })
})

describe('lastWrongAnswerFields', () => {
  const at = '2026-10-03T09:00:00.000Z'

  it.each([
    ['a wrong answer is kept, trimmed', {}, '  (B, T) ', { lastWrongAnswer: '(B, T)', lastWrongAt: at }],
    ['a wrong answer replaces the one before', { lastWrongAnswer: '(A)' }, '(B)', { lastWrongAnswer: '(B)', lastWrongAt: at }],
    ['a right answer empties a stored one and moves its clock', { lastWrongAnswer: '(A)' }, null, { lastWrongAnswer: '', lastWrongAt: at }],
    ['a blank wrong answer empties a stored one', { lastWrongAnswer: '(A)' }, '   ', { lastWrongAnswer: '', lastWrongAt: at }],
    ['a right answer with nothing stored changes nothing', {}, null, {}],
    ['no check at all changes nothing', { lastWrongAnswer: '(A)' }, undefined, {}],
  ] as const)('%s', (_name, card, answer, expected) => {
    expect(lastWrongAnswerFields(card, answer, at)).toEqual(expected)
  })

  it('caps a stored answer', () => {
    const fields = lastWrongAnswerFields({}, 'x'.repeat(MAX_LAST_WRONG_ANSWER * 2), at)
    expect(fields.lastWrongAnswer).toHaveLength(MAX_LAST_WRONG_ANSWER)
    expect(fields.lastWrongAnswer?.endsWith('…')).toBe(true)
  })
})
