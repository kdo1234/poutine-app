import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { windowsAgentLaunchSpec } from './agentLaunch'

describe('Windows Python agent launch', () => {
  it('starts pinned CPython on a loopback port and keeps the token out of argv', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'poutine-win-agent-'))
    try {
      const spec = windowsAgentLaunchSpec(
        { python: 'C:\\Python\\python.exe', agentDir: 'C:\\sandbox' },
        { scratchDir: scratch, token: 'bridge-token', runId: 'run-1', bridgePort: 9 },
      )
      expect(spec.file).toBe('C:\\Python\\python.exe')
      expect(spec.args).toEqual(['-m', 'poutine_sandbox_agent'])
      expect(spec.args.join(' ')).not.toContain('bridge-token')
      expect(spec.env.POUTINE_BRIDGE_PORT).toBe('9')
      expect(spec.env.POUTINE_BRIDGE_FD).toBeUndefined()
      expect(spec.env.POUTINE_BRIDGE_TOKEN).toBe('bridge-token')
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  })
})
