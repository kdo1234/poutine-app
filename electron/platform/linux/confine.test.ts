import { expect, it } from 'vitest'
import { linuxBubblewrapArgs, linuxBubblewrapPath } from './confine'

it('unshares the network unless the program must reach the bridge', () => {
  expect(linuxBubblewrapPath).toBe('/usr/bin/bwrap')
  expect(linuxBubblewrapArgs({ command: '/bin/true', args: [], cwd: '/tmp', shareNet: false })).toContain('--unshare-net')
  expect(linuxBubblewrapArgs({ command: '/bin/true', args: ['-m'], cwd: '/work', shareNet: true })).toContain('--share-net')
})
