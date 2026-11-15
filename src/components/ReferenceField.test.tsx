// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../domain/objectSchemas'
import * as notices from '../app/appNoticeStore'
import { ReferenceField } from './ReferenceField'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  renderSchemaInput: vi.fn((): null => null),
  pending: new Map<string, unknown>(),
}))

vi.mock('../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({ renderSchemaInput: mocks.renderSchemaInput, renderReferenceOpenButton: vi.fn() }),
}))
vi.mock('../app/contexts/VaultDraftsContextHooks', () => ({
  useVaultDrafts: () => ({ markObjectFieldTouched: vi.fn(), patchDraft: vi.fn(), patchDrafts: vi.fn(), pendingSingleReferenceTargets: mocks.pending }),
}))
vi.mock('../app/contexts/NavigationContextHooks', () => ({
  useNavigation: () => ({ openNamedObjectDraft: vi.fn(), }),
}))
vi.mock('../app/contexts/RecordActionsContextHooks', () => ({
  useRecordActions: () => ({ crud: { create: mocks.create } }),
}))

describe('ReferenceField', () => {
  it('creating a referenced object passes display', () => {
    const field = { key: 'projectId', label: 'Project', type: 'reference' } as unknown as ObjectFieldSchema
    ReferenceField({
      objectKey: 'task_1', recordId: 'task_1', field, refKind: 'project', draftFieldName: 'projectId', value: '',
      dictationId: 'd', dictationLabel: 'Project', labelForId: (id) => id,
    })
    const input = (mocks.renderSchemaInput.mock.calls as unknown as [{ referenceMenuAction?: { onSelect: (next: string) => void } }][])[0]?.[0]
    input?.referenceMenuAction?.onSelect(' Garden ')
    expect(mocks.create).toHaveBeenCalledWith('project', { display: 'Garden' })
  })

  it('a rejected create is reported and does not wait on a panel', async () => {
    mocks.pending.clear()
    mocks.renderSchemaInput.mockClear()
    mocks.create.mockReturnValueOnce(Promise.reject(new Error('nope')))
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    const field = { key: 'projectId', label: 'Project', type: 'reference' } as unknown as ObjectFieldSchema
    ReferenceField({
      objectKey: 'task_1', recordId: 'task_1', field, refKind: 'project', draftFieldName: 'projectId', value: '',
      dictationId: 'd', dictationLabel: 'Project', labelForId: (id) => id,
    })
    const input = (mocks.renderSchemaInput.mock.calls as unknown as [{ referenceMenuAction?: { onSelect: (next: string) => void } }][])[0]?.[0]
    input?.referenceMenuAction?.onSelect(' Garden ')
    await vi.waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(mocks.create).toHaveBeenCalledWith('project', { display: 'Garden' })
    expect(mocks.pending.size).toBe(0)
  })
})
