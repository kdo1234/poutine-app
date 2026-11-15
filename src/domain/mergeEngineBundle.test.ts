import { spawnSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'
import { beforeAll, describe, expect, it } from 'vitest'
import fieldWrites from '../../shared/contracts/merge/field-writes.json' with { type: 'json' }
import mergeCases from '../../shared/contracts/merge/cases.json' with { type: 'json' }
import { mergeVaultFile, writeVaultObjectField, type ObjectFieldWriteRequest } from './vaultFileMerge'

// The JavaScriptCore bundle (scripts/build-merge-bundle.mjs; `merge-bundle:check` keeps the
// committed copy current) is the engine itself: it runs in a bare context (only the JS
// built-ins JavaScriptCore has: no console, Node or DOM globals) and gives the same results as
// the TS module (SYNC-2).

type Bridge = {
  mergeVaultFileJson: (json: string, resolve?: (field: string, ours: string | null, theirs: string | null) => string | null) => string
  readFieldsJson: (json: string) => string
  writeObjectFieldJson: (json: string) => string
}

describe('merge engine bundle for JavaScriptCore', () => {
  const context: { PoutineMerge?: Bridge } = {}
  let bridge: Bridge

  beforeAll(() => {
    const built = spawnSync(process.execPath, ['scripts/build-merge-bundle.mjs', '--print'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    if (built.status !== 0) throw new Error(built.stderr)
    runInNewContext(built.stdout, context)
    bridge = context.PoutineMerge as Bridge
  })

  it('runs with no host globals and matches the TS engine on every shared case', () => {
    expect(bridge).toBeDefined()
    for (const testCase of mergeCases.cases) {
      if ('expand' in testCase) continue
      const text = (lines: readonly string[]) => (lines.length > 0 ? `${lines.join('\n')}\n` : '')
      const request = { path: testCase.path, base: testCase.base.length > 0 ? text(testCase.base) : null, ours: text(testCase.ours), theirs: text(testCase.theirs) }
      expect(JSON.parse(bridge.mergeVaultFileJson(JSON.stringify(request))), testCase.name).toEqual(mergeVaultFile(request))
    }
  })

  it('calls the resolution lookup across the bridge', () => {
    const task = (status: string) => `format = "poutine.task.v1"\nid = "task_m1"\ncreatedAt = 2026-10-01T09:00:00.000Z\nupdatedAt = 2026-10-01T09:00:00.000Z\nname = "T"\nstatus = "${status}"\n`
    const result = JSON.parse(bridge.mergeVaultFileJson(JSON.stringify({ path: 'task/task_m1.toml', base: task('open'), ours: task('done'), theirs: task('blocked') }), () => '"done"')) as unknown
    expect(result).toEqual({ status: 'merged', text: task('done') })
    expect(JSON.parse(bridge.readFieldsJson(JSON.stringify({ path: 'task/task_m1.toml', text: task('done') })))).toEqual({ format: 'poutine.task.v1', id: 'task_m1', createdAt: '2026-10-01T09:00:00.000Z', updatedAt: '2026-10-01T09:00:00.000Z', name: 'T', status: 'done' })
  })

  it('writes a conflict field across the bridge exactly as the TS engine does', () => {
    for (const testCase of fieldWrites.cases) {
      const request = { ...testCase, text: testCase.text === null ? null : `${testCase.text.join('\n')}\n` } as unknown as ObjectFieldWriteRequest
      expect(JSON.parse(bridge.writeObjectFieldJson(JSON.stringify(request))), testCase.name).toEqual(writeVaultObjectField(request))
    }
  })
})
