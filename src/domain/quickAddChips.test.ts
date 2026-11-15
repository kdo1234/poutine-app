import { describe, expect, it } from 'vitest'
import { quickAddChips, quickAddLeavesList, quickAddQueryAt, quickAddTagQueryAt, quickAddTaskScope, withoutQuery } from './quickAddChips'
import { parseQuickAdd } from './quickAddTokens'

describe('quickAddQueryAt', () => {
  it('finds the @ or ^ token the caret ends, with one space allowed after its first word', () => {
    expect(quickAddQueryAt('Call @ma', 8)).toEqual({ trigger: '@', start: 5, end: 8, query: 'ma' })
    expect(quickAddQueryAt('Call @', 6)).toEqual({ trigger: '@', start: 5, end: 6, query: '' })
    expect(quickAddQueryAt('Call @maria lo', 14)).toEqual({ trigger: '@', start: 5, end: 14, query: 'maria lo' })
    expect(quickAddQueryAt('File ^gar', 9)).toMatchObject({ trigger: '^', query: 'gar' })
    expect(quickAddQueryAt('(@ava', 5)).toMatchObject({ trigger: '@', query: 'ava' })
  })

  it('is null inside an email, after a letter, past a second space, or with the caret elsewhere', () => {
    expect(quickAddQueryAt('mail a@b.com', 12)).toBeNull()
    expect(quickAddQueryAt('x^2', 3)).toBeNull()
    expect(quickAddQueryAt('Call @maria lo then', 19)).toBeNull()
    expect(quickAddQueryAt('Call @ma today', 4)).toBeNull()
  })
})

describe('quickAddTagQueryAt', () => {
  it('finds the #tag the caret ends, with nothing typed after the # too', () => {
    expect(quickAddTagQueryAt('Weed #gar', 9)).toEqual({ start: 5, end: 9, query: 'gar' })
    expect(quickAddTagQueryAt('Weed #', 6)).toEqual({ start: 5, end: 6, query: '' })
    expect(quickAddTagQueryAt('issue#4', 7)).toBeNull()
    expect(quickAddTagQueryAt('Fix #12', 7)).toBeNull()
  })
})

describe('withoutQuery', () => {
  it('cuts the token and joins the words around it with one space', () => {
    expect(withoutQuery('Call @ma about it', { start: 5, end: 8 })).toEqual({ text: 'Call about it', caret: 5 })
    expect(withoutQuery('@ma', { start: 0, end: 3 })).toEqual({ text: '', caret: 0 })
  })
})

describe('quickAddChips', () => {
  it('lists picks first, then one date, urgency and unpicked people', () => {
    const parse = parseQuickAdd('Call @Ava Friday or Monday !', { today: new Date(2026, 9, 27) })
    const chips = quickAddChips(parse, [{ trigger: '^', id: 'project_garden', label: 'Garden' }])
    expect(chips.map((chip) => [chip.kind, chip.label])).toEqual([['project', 'Garden'], ['person', '@Ava'], ['date', 'Friday'], ['urgency', 'Urgent']])
  })
})

describe('quickAddTaskScope', () => {
  it('puts a picked project and a read date over the row, and adds people to its assignees', () => {
    const scope = quickAddTaskScope(
      { projectId: 'project_house', assignees: ['person_me'], status: 'open' },
      { dueDate: '2026-10-30', urgent: true },
      [{ trigger: '@', id: 'person_ava', label: 'Ava' }, { trigger: '^', id: 'project_garden', label: 'Garden' }],
    )
    expect(scope).toEqual({ projectId: 'project_garden', assignees: ['person_me', 'person_ava'], status: 'open', dueDate: '2026-10-30', urgent: true })
  })

  it('says a task leaves its list only when the list had that project or day', () => {
    expect(quickAddLeavesList({ projectId: 'project_house' }, { projectId: 'project_garden' })).toBe(true)
    expect(quickAddLeavesList({ dueDate: '2026-10-31' }, { dueDate: '2026-11-01' })).toBe(true)
    expect(quickAddLeavesList({}, { projectId: 'project_garden', dueDate: '2026-11-01' })).toBe(false)
    expect(quickAddLeavesList({ projectId: 'project_house' }, { projectId: 'project_house', assignees: ['person_ava'] })).toBe(false)
  })
})
