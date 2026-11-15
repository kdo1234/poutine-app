import { describe, expect, it } from 'vitest'
import { objectReferenceLinkLines, objectReferenceUrl } from './objectReferenceLinks'

describe('finding object links in a long body (R1)', () => {
  it('numbers lines and occurrences as before', () => {
    const body = `a\n[x](${objectReferenceUrl('task_aaaaaaaa')})\n\ntext [y](${objectReferenceUrl('task_bbbbbbbb')}) [z](${objectReferenceUrl('task_aaaaaaaa')})\n`
    expect(objectReferenceLinkLines(body)).toEqual([
      { id: 'task_aaaaaaaa', line: 1, occurrence: 0 },
      { id: 'task_bbbbbbbb', line: 3, occurrence: 0 },
      { id: 'task_aaaaaaaa', line: 3, occurrence: 1 },
    ])
  })

  it('finds 20,000 links in about a second, not in tens of seconds', () => {
    const lines = Array.from({ length: 20_000 }, (_, index) => `- [task ${index}](${objectReferenceUrl(`task_${String(index).padStart(8, '0')}`)}) some words after it`)
    const started = performance.now()
    const found = objectReferenceLinkLines(lines.join('\n'))
    expect(found).toHaveLength(20_000)
    expect(found.at(-1)?.line).toBe(19_999)
    expect(performance.now() - started).toBeLessThan(3_000)
  })
})
