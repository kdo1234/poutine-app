import { describe, expect, it } from 'vitest'
import { kindNewLabel, kindUntitledLabel } from './kindLabels'
import { kindFacts, kindNames } from './kindData'
import { objectKindDisplayName } from './objectKindConfig'

const todaysNewLabels: Record<string, string> = {
  person: 'New person', project: 'New project', task: 'New task', note: 'New note', transcript: 'New transcript',
  paper: 'New paper', source: 'New source', routine: 'New routine', report: 'New report',
  card: 'New card', study: 'New study', team: 'New team', learnday: 'New learn day', learnpack: 'New learnpack',
}

describe('kind labels', () => {
  it('names every kind by its label, not by splitting its id', () => {
    expect(kindNames.map((kind) => objectKindDisplayName(kind))).toEqual(kindNames.map((kind) => kindFacts[kind].labelSingular))
    expect(objectKindDisplayName('learnday')).toBe('Learn day')
  })

  it("gives every kind's new label", () => {
    const labels = Object.fromEntries(kindNames.filter((kind) => kind in todaysNewLabels).map((kind) => [kind, kindNewLabel(kind)]))
    expect(labels).toEqual(todaysNewLabels)
  })

  it('untitled comes from the kind', () => {
    expect(kindUntitledLabel('transcript')).toBe('Untitled')
    expect(kindUntitledLabel('note')).toBe('Untitled')
  })
})
