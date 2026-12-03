import { describe, expect, it } from 'vitest'
import { dispatchGitCall, type EncodedValue } from './remoteGitCall'

const settings = 'format: poutine.settings.v1\nvaultId: vault-a\nsharedVault: true\n'

describe('Windows merge calls', () => {
  it('reads the vault id with the shared settings parser', () => {
    const id = dispatchGitCall('PoutineVaultIdentity', 'parseVaultId', [{ t: 'string', v: settings }], () => ({ t: 'null' }))
    expect(id).toEqual({ t: 'string', v: 'vault-a' })
    const shared = dispatchGitCall('PoutineVaultIdentity', 'isSharedVault', [{ t: 'string', v: settings }], () => ({ t: 'null' }))
    expect(shared).toEqual({ t: 'bool', v: true })
  })

  it('passes a resolver result back into the merge', () => {
    const task = (name: string) => `format = "poutine.task.v1"\nid = "task_1"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = "${name}"\nstatus = "open"\n`
    const base = task('A')
    const ours = task('Ours')
    const theirs = task('Theirs')
    const seen: string[] = []
    const result = dispatchGitCall(
      'PoutineMerge',
      'mergeVaultFileJson',
      [
        { t: 'string', v: JSON.stringify({ path: 'task/task_1.toml', base, ours, theirs }) },
        { t: 'fn', id: 1 },
      ],
      (_id, args) => {
        seen.push(args.map((arg) => (arg.t === 'string' ? arg.v : arg.t)).join('|'))
        return { t: 'string', v: '"Kept"' }
      },
    )
    expect(result.t).toBe('string')
    if (result.t !== 'string') return
    expect(result.v).toContain('Kept')
    expect(seen.some((line) => line.includes('name'))).toBe(true)
  })

  it('reports a missing global instead of merging', () => {
    expect(() => dispatchGitCall('OtherEngine', 'mergeVaultFileJson', [], () => ({ t: 'null' }) as EncodedValue)).toThrow(/defines no OtherEngine/u)
  })
})
