// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

import type { IPadPowerDimEvent } from '../platform/powerDim'
import { powerDimWorkloadPolicy } from './powerDimWorkloadPolicy'

const activeEvent: IPadPowerDimEvent = {
  state: 'active',
  lowPowerMode: false,
  dimAfterMs: 30000,
  suppressionReasons: [],
  brightnessManaged: false,
  availability: { available: true },
}

const dimmedEvent: IPadPowerDimEvent = {
  state: 'dimmed',
  lowPowerMode: true,
  dimAfterMs: 10000,
  suppressionReasons: ['drawing'],
  brightnessManaged: true,
  availability: { available: true },
}

describe('powerDimWorkloadPolicy', () => {
  it('stores the latest native event and notifies subscribers', () => {
    powerDimWorkloadPolicy.setEvent(activeEvent)
    const listener = vi.fn()

    const unsubscribe = powerDimWorkloadPolicy.subscribe(listener)
    powerDimWorkloadPolicy.setEvent(dimmedEvent)

    expect(listener).toHaveBeenCalledTimes(1)
    expect(powerDimWorkloadPolicy.getSnapshot()).toBe('dimmed')
    expect(powerDimWorkloadPolicy.getEvent()).toEqual(dimmedEvent)

    unsubscribe()
    powerDimWorkloadPolicy.setEvent(activeEvent)

    expect(listener).toHaveBeenCalledTimes(1)
    expect(powerDimWorkloadPolicy.getSnapshot()).toBe('active')
    expect(powerDimWorkloadPolicy.getEvent()).toEqual(activeEvent)
  })
})
