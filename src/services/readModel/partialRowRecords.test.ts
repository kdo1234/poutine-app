import { afterEach, describe, expect, it } from 'vitest'
import { createBlankCardRecord } from '../../domain/cards'
import type { WorkspaceObject } from '../../domain/types'
import { createTestVault } from '../../test/testVaultFactory'
import { clearObjectBases } from '../vaultObjectBaseRevisions'
import { saveObjectThroughBoundary } from '../vaultSaveBoundary'
import { markPartialRowRecord } from './partialRowRecords'

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  clearObjectBases()
})

const cardId = 'card_row00001'

describe('read-model row records are never saved back whole (STORE-4, READ-3)', () => {
  it('the save boundary refuses a marked row record and leaves the file as it was', async () => {
    const history = JSON.stringify([{ at: '2026-07-01T09:00:00.000Z', grade: 'good' }])
    const onDisk = { ...createBlankCardRecord({ id: cardId, front: 'Q?', back: 'A', reviewLog: history }) }
    const vault = createTestVault({ objects: [{ kind: 'card', object: onDisk }] })
    vault.installElectronApi()
    const before = vault.readObjectFile('card', cardId)
    const row = markPartialRowRecord(createBlankCardRecord({ id: cardId, front: 'Q?', back: 'A' }), ['reviewLog'])
    await expect(saveObjectThroughBoundary(vault.root, 'card', row as WorkspaceObject)).rejects.toThrow('from a read-model row')
    expect(vault.readObjectFile('card', cardId)).toBe(before)
  })
})
