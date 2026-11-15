import { describe, expect, it } from 'vitest'
import { learndayIdFor } from '../learn/activity/learndayIds'
import { studyIdForSlug } from '../learn/domain/studyIds'
import { learnpackIdFor } from '../learn/pack/installedPacks'
import { createShortId } from './ids'
import { kindFacts, kindNames } from './kindData'
import { recurringSuccessorId } from './recurringTaskMaterialization'
import { createPageIdForTime, createTranscriptIdForTime } from './references'

// What each kind's creator mints, one id per kind, written once here (the generator derives `idShape` from the
// kind's idStrategy, or takes the TOML's `[id] shape`).
const minted: Record<string, () => string> = {
  task: () => recurringSuccessorId('task_ab12cd34', '2026-11-03'),
  transcript: () => createTranscriptIdForTime(new Date(2026, 10, 3, 14, 30, 5), []),
  paper: () => createPageIdForTime(new Date(2026, 10, 3, 14, 30, 5), []),
  learnday: () => learndayIdFor('2026-11-03', 'mac1'),
  study: () => studyIdForSlug('scaled-dot-product-attention'),
  learnpack: () => learnpackIdFor('ai-basics'),
}

describe('kind id shapes', () => {
  it("each kind's minted ids match idShape", () => {
    for (const kind of kindNames) {
      const shape = (kindFacts[kind].kindPolicy as { idShape?: string }).idShape
      expect(shape, kind).toBeTypeOf('string')
      const id = minted[kind]?.() ?? createShortId(kind as Parameters<typeof createShortId>[0])
      expect(new RegExp(shape ?? '', 'u').test(id), `${kind}: ${id} vs ${shape}`).toBe(true)
    }
  })

  it('a random id of the task kind also matches', () => {
    expect(new RegExp((kindFacts.task.kindPolicy as { idShape: string }).idShape, 'u').test(createShortId('task'))).toBe(true)
  })
})
