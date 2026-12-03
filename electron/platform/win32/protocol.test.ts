import { join } from 'node:path'
import { expect, it } from 'vitest'
import { windowsRepoProtocolTarget } from './protocol'

it('points poutine:// at electron.exe', () => {
  expect(windowsRepoProtocolTarget('D:/repo')).toEqual({
    path: join('D:/repo', 'node_modules', 'electron', 'dist', 'electron.exe'),
    args: ['D:/repo'],
  })
})
