import { join } from 'node:path'
import { expect, it } from 'vitest'
import { linuxRepoProtocolTarget } from './protocol'

it('points poutine:// at the repo Electron binary', () => {
  expect(linuxRepoProtocolTarget('/repo')).toEqual({
    path: join('/repo', 'node_modules', 'electron', 'dist', 'electron'),
    args: ['/repo'],
  })
})
