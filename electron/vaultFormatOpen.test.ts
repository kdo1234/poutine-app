import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { stampedVaultFormatMarkerText, vaultFormatMarkerPath, vaultOpenReadOnlyMessage, vaultOpenRefusedMessage } from '../src/domain/vaultFormat'
import { openVaultFormat, stampVaultFormatMarker } from './vaultFormatOpen'
import { createVaultWriteQueue, type VaultFileOp } from './vaultWriteQueue'
import { useTempDirs } from '../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

// IN10 (D8): the desktop vault-open gate. A queue on a real folder: writes land on disk.
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function vault(marker?: string) {
  const root = temp.make('poutine-vault-format-open-')
  roots.push(root)
  const markerFile = join(root, ...vaultFormatMarkerPath.split('/'))
  if (marker !== undefined) {
    mkdirSync(dirname(markerFile), { recursive: true })
    writeFileSync(markerFile, marker)
  }
  const queue = createVaultWriteQueue({
    readText: async () => null,
    readBytes: async () => null,
    apply: async (op: VaultFileOp) => {
      if (op.type !== 'write') return
      mkdirSync(dirname(join(root, op.path)), { recursive: true })
      writeFileSync(join(root, op.path), op.content)
    },
    commit: async () => ({ committed: true }),
    onCommitHealth: () => undefined,
  }, { autoCommit: false })
  return { root, queue, markerFile }
}

describe('vault-open format gate (IN10)', () => {
  it('opens a vault whose marker requires poutine.future.v9 read-only: every write throws', async () => {
    const { root, queue } = vault(JSON.stringify({ format: 'poutine.vaultFormat.v2', requiredFormats: ['poutine.future.v9'] }))
    const message = vaultOpenReadOnlyMessage(['poutine.future.v9'])

    const opened = await openVaultFormat(root, queue, '0.1.0')

    expect(opened).toEqual({ state: { kind: 'read-only', formats: ['poutine.future.v9'], message }, stamp: false })
    await expect(queue.write({ path: 'tasks/task_a.toml', content: 'x' })).rejects.toThrow(message)
    await expect(queue.run('agent', async (context) => context.writeText('notes/a.md', 'x'))).rejects.toThrow(message)
    await expect(queue.snapshot()).rejects.toThrow(message)
    // The close flush has nothing to commit and resolves.
    await expect(queue.drain()).resolves.toEqual({ ok: true, committed: false })
  })

  it('refuses a vault of the previous format and does not rewrite it', async () => {
    const marker = JSON.stringify({ format: 'poutine.vaultFormat.v1' })
    const { root, queue, markerFile } = vault(marker)
    const opened = await openVaultFormat(root, queue)
    expect(opened).toEqual({ state: { kind: 'refused', message: vaultOpenRefusedMessage }, stamp: false })
    expect(readFileSync(markerFile, 'utf8')).toBe(marker)
    await expect(queue.write({ path: 'notes/a.md', content: 'x' })).rejects.toThrow(vaultOpenRefusedMessage)
  })

  it('stamps this build\'s marker into a vault without one, and writes go ahead', async () => {
    const { root, queue, markerFile } = vault()
    const opened = await openVaultFormat(root, queue)
    expect(opened).toEqual({ state: { kind: 'writable' }, stamp: true })
    await queue.run('vault-open', stampVaultFormatMarker)
    expect(readFileSync(markerFile, 'utf8')).toBe(stampedVaultFormatMarkerText())
    expect(await openVaultFormat(root, queue)).toEqual({ state: { kind: 'writable' }, stamp: false })
    await expect(queue.write({ path: 'tasks/task_a.toml', content: 'x' })).resolves.toMatchObject({ ok: true })
  })

  it('lifts the refusal when a later open finds a marker this build satisfies', async () => {
    const { root, queue, markerFile } = vault(JSON.stringify({ format: 'poutine.vaultFormat.v3' }))
    await openVaultFormat(root, queue)
    writeFileSync(markerFile, stampedVaultFormatMarkerText())
    await openVaultFormat(root, queue)
    await expect(queue.write({ path: 'tasks/task_a.toml', content: 'x' })).resolves.toMatchObject({ ok: true })
  })
})
