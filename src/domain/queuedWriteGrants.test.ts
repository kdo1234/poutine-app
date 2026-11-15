import { describe, expect, it } from 'vitest'
import {
  groupQueuedWriteGrants,
  parseQueuedWriteGrants,
  queuedWriteGrantsFormat,
  serializeQueuedWriteGrants,
  type QueuedWriteGrant,
} from './queuedWriteGrants'

const due = Date.UTC(2026, 6, 6, 12, 0)

function grant(owner = 'agentrun_a', dueAt = due): QueuedWriteGrant {
  return {
    vaultRoot: '/vaults/one',
    owner,
    tool: 'delete_object',
    args: { id: 'task_1' },
    context: { label: 'Harbor', kind: 'task', path: 'task/task_1.toml' },
    origin: { source: 'routine', routineName: 'Morning briefing', runId: owner },
    dueAt,
    routineId: 'routine_1',
    routineName: 'Morning briefing',
    label: 'Delete an object (Harbor)',
  }
}

describe('queued write grants', () => {
  it('round-trips a grant and skips an entry that is not a write', () => {
    const text = serializeQueuedWriteGrants([grant(), grant('agentrun_b', due + 1000)])
    const parsed = parseQueuedWriteGrants(text.replace('"grants":[', '"grants":[null,{"tool":"no"},'))
    expect(parsed).toEqual([grant(), grant('agentrun_b', due + 1000)])
    expect(text.endsWith('\n')).toBe(true)
    expect(text).toContain(queuedWriteGrantsFormat)
  })

  it('returns null for a file that is not this format, so the caller does not overwrite it', () => {
    expect(parseQueuedWriteGrants('')).toBeNull()
    expect(parseQueuedWriteGrants('{')).toBeNull()
    expect(parseQueuedWriteGrants('[]')).toBeNull()
    expect(parseQueuedWriteGrants('{"format":"other","grants":[]}')).toBeNull()
    expect(parseQueuedWriteGrants('{"grants":[]}')).toBeNull()
  })

  it('groups one run\'s writes at the earliest 08:00 and keeps another run apart', () => {
    const groups = groupQueuedWriteGrants([
      grant('agentrun_a', due + 5000),
      { ...grant('agentrun_a', due), tool: 'update_object', label: 'Update an object (Pier)' },
      grant('agentrun_b', due + 1000),
    ])
    expect(groups).toEqual([
      {
        vaultRoot: '/vaults/one',
        owner: 'agentrun_a',
        routineId: 'routine_1',
        routineName: 'Morning briefing',
        labels: ['Delete an object (Harbor)', 'Update an object (Pier)'],
        dueAt: due,
      },
      {
        vaultRoot: '/vaults/one',
        owner: 'agentrun_b',
        routineId: 'routine_1',
        routineName: 'Morning briefing',
        labels: ['Delete an object (Harbor)'],
        dueAt: due + 1000,
      },
    ])
  })
})
