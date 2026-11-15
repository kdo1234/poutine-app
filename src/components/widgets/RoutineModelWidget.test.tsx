import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { RoutineRecord } from '../../domain/types'
import RoutineModelWidget from './RoutineModelWidget'

vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({ useVaultDrafts: () => ({ draftField: (_id: string, _key: string, fallback: unknown) => fallback }) }))
vi.mock('../../app/contexts/ModelConfigContextHooks', () => ({ useOptionalModelConfig: () => ({ selectedModel: { provider: 'ollama', model: 'm0' } }) }))
vi.mock('../ModelPicker', () => ({
  ModelPicker: (props: { defaultLabel: string; onChange: (model: { provider: string; model: string; baseUrl: string } | null) => void }) => (
    <button type="button" onClick={() => props.onChange({ provider: 'openai', model: 'gpt-x', baseUrl: 'https://example.test' })}>{props.defaultLabel}</button>
  ),
}))

describe('RoutineModelWidget', () => {
  it('one pick writes all three fields', () => {
    const onChange = vi.fn()
    render(<RoutineModelWidget kind="routine" record={{ id: 'routine_a' } as RoutineRecord} recordId="routine_a" errorKey="routine:routine_a"
      field={{ key: 'modelProvider' } as ObjectFieldSchema} fields={['modelProvider', 'model', 'modelBaseUrl']} value="" error="" disabled={false} onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Default (Ollama · m0)' }))
    expect(onChange.mock.calls).toEqual([['modelProvider', 'openai'], ['model', 'gpt-x'], ['modelBaseUrl', 'https://example.test']])
  })
})
