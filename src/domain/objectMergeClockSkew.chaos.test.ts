import { recordWithDefaults } from './newRecord'
/**
 * Clock-skew chaos for the field-level three-way merge (objectThreeWayMerge.ts,
 * the TS twin of PoutineGitCore's StructuredPoutineGitConflictResolver): two
 * devices whose clocks are hours to days apart edit the same task. Only
 * `updatedAt` is ever decided by time — the later of the two SYNCED strings
 * (design B3: both devices see the same two values, so both pick the same one;
 * the device whose clock is ahead wins that field). Content must never depend on
 * the clocks: which side is ahead, or which side merges, gives the same fields.
 */
import { describe, expect, it } from 'vitest'
import { chaosTestTimeout, forEachChaosSeed } from '../test/chaosTesting'
import type { SeededRandom } from './seededRandom'
import { mergeObjectRevisions } from './objectThreeWayMerge'
import type { TaskRecord } from './types'

const hour = 60 * 60_000

function edit(random: SeededRandom, base: TaskRecord, at: number): TaskRecord {
  const next: TaskRecord = { ...base, updatedAt: new Date(at).toISOString() }
  if (random.chance(0.4)) next.status = random.pick(['open', 'done', 'new'])
  if (random.chance(0.4)) next.urgent = !base.urgent
  if (random.chance(0.4)) next.assignees = [...base.assignees, `person_${random.pick(['b', 'c', 'd'])}`]
  if (random.chance(0.4)) next.name = `${base.name} ${random.pick(['today', 'soon', 'later'])}`
  if (random.chance(0.3)) next.dueDate = random.pick(['2026-10-01', '2026-10-15'])
  return next
}

function withoutUpdatedAt(task: TaskRecord) {
  const { updatedAt: _updatedAt, ...rest } = task
  return rest
}

describe('three-way merge under clock skew (chaos)', () => {
  it('content never depends on whose clock is ahead; updatedAt is the later synced value on both devices', async () => {
    await forEachChaosSeed('merge.clockSkew', { seeds: [1, 2, 3, 4, 5, 6, 7, 8], deepSeeds: 2000 }, async (random) => {
      const now = Date.parse('2026-09-29T10:00:00.000Z')
      const base: TaskRecord = recordWithDefaults('task', {
        id: 'task_skew0001', name: 'Plan', status: 'open', assignees: ['person_a'], urgent: false,
        createdAt: '2026-09-01T00:00:00.000Z', updatedAt: '2026-09-28T00:00:00.000Z',
      })
      // Odd milliseconds: an edit stamped exactly the base's updatedAt would look like "no change".
      const skewA = random.int(-72, 72) * hour + random.int(1, 59_999)
      const skewB = random.int(-72, 72) * hour + random.int(1, 59_999)
      const local = edit(random, base, now + skewA)
      const remote = edit(random, base, now + random.int(-2, 2) * hour + skewB)
      const onA = mergeObjectRevisions('task', base, local, remote)
      const onB = mergeObjectRevisions('task', base, remote, local)
      // The same edits made at other (skewed) times merge to the same content.
      const reclocked = mergeObjectRevisions('task', base, { ...local, updatedAt: remote.updatedAt }, { ...remote, updatedAt: local.updatedAt })
      const context = `skew A ${(skewA / hour).toFixed(2)} h, B ${(skewB / hour).toFixed(2)} h`
      expect(onB.status, context).toBe(onA.status)
      expect(reclocked.status, context).toBe(onA.status)
      if (onA.status === 'conflict' && onB.status === 'conflict') {
        expect([...onB.fields].sort(), context).toEqual([...onA.fields].sort())
        return
      }
      if (onA.status !== 'merged' || onB.status !== 'merged' || reclocked.status !== 'merged') throw new Error(`unreachable: ${context}`)
      const a = onA.object as TaskRecord
      const b = onB.object as TaskRecord
      expect(withoutUpdatedAt(b).status, context).toEqual(withoutUpdatedAt(a).status)
      expect(b.urgent, context).toEqual(a.urgent)
      expect(b.dueDate, context).toEqual(a.dueDate)
      expect([...b.assignees].sort(), context).toEqual([...a.assignees].sort())
      expect(withoutUpdatedAt(reclocked.object as TaskRecord), context).toEqual(withoutUpdatedAt(a))
      const later = [local.updatedAt, remote.updatedAt].sort().at(-1)
      expect(a.updatedAt, context).toBe(later)
      expect(b.updatedAt, context).toBe(later)
    })
  }, chaosTestTimeout(60_000))
})
