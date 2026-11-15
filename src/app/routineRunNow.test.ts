// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerRoutineRunNow, runRoutineNow } from './routineRunNow'

let unregister: () => void = () => undefined
afterEach(() => unregister())

describe('runRoutineNow — the routine panel\'s handle on this window\'s routine', () => {
  it('is unavailable while no routine is running for the vault', async () => {
    await expect(runRoutineNow('/vault', 'routine_a')).resolves.toEqual({ status: 'unavailable' })
  })

  it('delegates to the routine registered for that vault, and stops after unregister', async () => {
    const runNow = vi.fn(async () => ({ status: 'ran' as const, reportId: 'report_a' }))
    unregister = registerRoutineRunNow('/vault', { runNow, previewInput: async () => null })
    await expect(runRoutineNow('/vault', 'routine_a')).resolves.toEqual({ status: 'ran', reportId: 'report_a' })
    await expect(runRoutineNow('/other-vault', 'routine_a')).resolves.toEqual({ status: 'unavailable' })
    unregister()
    await expect(runRoutineNow('/vault', 'routine_a')).resolves.toEqual({ status: 'unavailable' })
  })
})
