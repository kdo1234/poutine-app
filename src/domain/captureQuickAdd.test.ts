import { describe, expect, it } from 'vitest'
import { captureQuickAddNames, readCaptureQuickAdd } from './captureQuickAdd'

const today = '2026-10-27'

describe('native capture quick add', () => {
  it('lists the typed @names, and in a dictated capture the "for <Name>" phrases too', () => {
    expect(captureQuickAddNames({ text: 'Call @Ava tomorrow\nmore', today })).toEqual(['Ava'])
    expect(captureQuickAddNames({ text: 'Order seeds for Maya Lopez tag spring', today, spoken: true })).toEqual(['Maya Lopez'])
    expect(captureQuickAddNames({ text: 'Order seeds for Maya Lopez', today })).toEqual([])
  })

  it('reads the date, urgency and tags, and assigns and cuts only resolved names', () => {
    expect(readCaptureQuickAdd({ text: 'Call @Ava and @Bea tomorrow #Home !', today, people: { Ava: 'person_ava' } })).toEqual({
      title: 'Call and @Bea', dueDate: '2026-10-28', urgent: true, tags: ['home'], assignees: ['person_ava'],
    })
  })

  it('reads a dictated capture\'s phrases; ^project and unresolved names stay words', () => {
    expect(readCaptureQuickAdd({ text: 'Order seeds for Maya Lopez in the Moon project due Friday tag spring', today, spoken: true, people: { 'Maya Lopez': 'person_maya' } })).toEqual({
      title: 'Order seeds in the Moon project', dueDate: '2026-10-30', urgent: false, tags: ['spring'], assignees: ['person_maya'],
    })
    expect(readCaptureQuickAdd({ text: 'File under ^garden', today }).title).toBe('File under ^garden')
  })

  it('keeps a first line that is only a date as its title', () => {
    expect(readCaptureQuickAdd({ text: 'tomorrow', today })).toMatchObject({ title: 'tomorrow', dueDate: '2026-10-28' })
  })
})
