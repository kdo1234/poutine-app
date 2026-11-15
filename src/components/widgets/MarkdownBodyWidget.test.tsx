import { cleanup, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ObjectFieldSchema } from '../../domain/objectSchemas'
import type { NoteRecord } from '../../domain/types'
import MarkdownBodyWidget from './MarkdownBodyWidget'

const mocks = vi.hoisted(() => ({
  fieldProps: { current: null as null | { onChange: (next: string) => void; label: string; recordId: string; value: string } },
  bindingInput: { current: null as null | { baseBody: string; draftBody: string | undefined } },
}))

vi.mock('../../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: () => ({ vaultPath: '/vault' }) }))
vi.mock('../../app/contexts/VaultDraftsContextHooks', () => ({ useVaultDrafts: () => ({ draftField: (_id: string, _key: string, _fallback: unknown) => 'draft text' }) }))
vi.mock('../../app/platformPolicy', () => ({ usePlatformUiPolicy: () => ({ noteEditorChrome: 'toolbar' }) }))
vi.mock('../../app/pendingLocalEdits', () => ({ hasPendingLocalEdit: () => false, usePendingLocalEditTracking: () => undefined }))
vi.mock('../../app/useNoteBodyEditorBinding', () => ({
  useNoteBodyEditorBinding: (input: { baseBody: string; draftBody: string | undefined }) => {
    mocks.bindingInput.current = input
    return { value: input.draftBody ?? input.baseBody }
  },
}))
vi.mock('./MarkdownBodyField', () => ({
  MarkdownBodyField: (props: { onChange: (next: string) => void; label: string; recordId: string; value: string }) => {
    mocks.fieldProps.current = props
    return null
  },
}))

const bodyField = { key: 'body', label: 'Body' } as ObjectFieldSchema

function widget(onChange = vi.fn()) {
  render(
    <MarkdownBodyWidget kind="note" record={{ id: 'note_1', body: 'saved text' } as NoteRecord} recordId="note_1" errorKey="note:note_1"
      field={bodyField} fields={['body']} value="the form draft" error="" disabled={false} onChange={onChange} />,
  )
  return onChange
}

beforeEach(() => {
  cleanup()
  mocks.fieldProps.current = null
  mocks.bindingInput.current = null
})

describe('MarkdownBodyWidget', () => {
  it('edits write under the field key', () => {
    const onChange = widget()
    mocks.fieldProps.current?.onChange('new text')
    expect(onChange).toHaveBeenCalledWith('body', 'new text')
  })

  it("the base body is the record's, not the draft", () => {
    widget()
    expect(mocks.bindingInput.current?.baseBody).toBe('saved text')
  })

  it('mounting writes nothing', () => {
    const onChange = widget()
    expect(mocks.fieldProps.current?.value).toBe('draft text')
    expect(onChange).not.toHaveBeenCalled()
  })
})
