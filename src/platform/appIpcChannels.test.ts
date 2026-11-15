import { describe, expect, it } from 'vitest'
import { appIpcChannels } from './appIpcChannels'

describe('appIpcChannels', () => {
  it('every key is an app: channel and none is an app:lanSync channel', () => {
    const keys = Object.keys(appIpcChannels)
    const outside = keys.filter((key) => !key.startsWith('app:') || key.startsWith('app:lanSync'))
    expect(outside).toEqual([])
    expect(keys).toContain('app:readSettings')
  })
})
