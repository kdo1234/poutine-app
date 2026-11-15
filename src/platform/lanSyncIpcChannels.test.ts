import { describe, expect, it } from 'vitest'
import { ipcChannels as domainIpcChannels } from './ipcChannels'
import { lanSyncIpcChannels } from './lanSyncIpcChannels'

describe('lanSyncIpcChannels', () => {
  it('every key is an app:lanSync channel and the domain table no longer holds one', () => {
    const keys = Object.keys(lanSyncIpcChannels)
    expect(keys.filter((key) => !key.startsWith('app:lanSync'))).toEqual([])
    expect(keys).toContain('app:lanSyncConfigure')
    expect(keys).toContain('app:lanSyncCommand')
    expect(Object.keys(domainIpcChannels).filter((key) => key.startsWith('app:lanSync'))).toEqual([])
  })
})
