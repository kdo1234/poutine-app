import { expect, it } from 'vitest'
import { linuxClaudeSandbox } from './claudeSandbox'

it('wraps Claude in bubblewrap and shares the network', () => {
  const wrapped = linuxClaudeSandbox().wrap('/usr/bin/claude', ['--version'], '/work', { PATH: '/usr/bin' }, 'http://127.0.0.1/mcp')
  expect(wrapped.command).toBe('/usr/bin/bwrap')
  expect(wrapped.args).toContain('--share-net')
  expect(wrapped.args).toContain('/usr/bin/claude')
  expect(wrapped.cwd).toBe('/work')
})
