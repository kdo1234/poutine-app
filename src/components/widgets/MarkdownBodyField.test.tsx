import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownBodyField, type MarkdownBodyHost } from './MarkdownBodyField'
import { shownAppError } from '../../test/shownAppError'

const mocks = vi.hoisted(() => ({
  clearPendingLocalEdit: vi.fn(),
  editorProps: { current: null as null | Record<string, unknown> },
  showAppError: vi.fn(),
}))

vi.mock('../../app/pendingLocalEdits', () => ({ clearPendingLocalEdit: mocks.clearPendingLocalEdit }))
vi.mock('../../app/fieldUndoSession', () => ({ finishFieldUndoSession: vi.fn() }))
vi.mock('../../app/objectLinkSearch', () => ({ createObjectLinkSearch: () => vi.fn() }))
vi.mock('../../app/readModel/hooks', () => ({ useReadModelView: () => ({}) }))
vi.mock('../../app/contexts/VaultSettingsContextHooks', () => ({ useVaultSettings: () => ({ vaultPath: '/vault', showAppError: mocks.showAppError }) }))
vi.mock('../../app/contexts/NavigationContextHooks', () => ({ useNavigation: () => ({}) }))
vi.mock('../../app/contexts/PanelHelpersContextHooks', () => ({
  usePanelKit: () => ({ objectReferenceLabel: (id: string) => id, transcription: { dictationButton: (id: string) => <i data-testid="mic">{id}</i> } }),
}))
vi.mock('../lazyEditors', () => ({
  MarkdownBodyEditor: (props: Record<string, unknown>): ReactNode => {
    mocks.editorProps.current = props
    return (
      <div data-testid="editor">
        {(props['renderDictation'] as (insert: (text: string) => void) => ReactNode)(() => undefined)}
      </div>
    )
  },
}))

const binding = { value: 'hello', revision: 1, hash: 'h', explicitReloadToken: 't', bodyChanged: vi.fn(), editorCommitted: vi.fn(), replaceEditorBody: vi.fn() }

function field(props: { value?: string; onChange?: (next: string) => void; host?: MarkdownBodyHost; onEditorError?: (message: string) => void } = {}) {
  return render(
    <MarkdownBodyField
      panelId="panel_1" recordId="note_1" errorKey="note:note_1" kindLabel="note" label="Body" disabled={false}
      value={props.value ?? 'hello'} binding={binding as never} chrome="toolbar"
      onChange={props.onChange ?? (() => undefined)} host={props.host} onEditorError={props.onEditorError}
    />,
  )
}

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
  mocks.editorProps.current = null
})

describe('MarkdownBodyField', () => {
  it('a plain-text note shows the notice and edits through onChange', () => {
    const onChange = vi.fn()
    field({ value: 'x'.repeat(2_000_001), onChange })
    expect(screen.queryByTestId('editor')).toBeNull()
    expect(screen.getByRole('note')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'typed' } })
    expect(onChange).toHaveBeenCalledWith('typed')
    expect(binding.bodyChanged).toHaveBeenCalledWith('typed')
  })

  it('an editor change commits, patches and clears the pending edit', () => {
    const onChange = vi.fn()
    field({ onChange })
    ;(mocks.editorProps.current?.['onChange'] as (next: string, metadata: { revision: number; hash: string }) => void)('next', { revision: 3, hash: 'abc' })
    expect(binding.editorCommitted).toHaveBeenCalledWith('next', 3, 'abc')
    expect(onChange).toHaveBeenCalledWith('next')
    expect(mocks.clearPendingLocalEdit).toHaveBeenCalledWith('/vault', 'note_1')
  })

  it('mounting writes nothing', () => {
    const onChange = vi.fn()
    field({ onChange })
    expect(mocks.editorProps.current?.['value']).toBe('hello')
    expect(onChange).not.toHaveBeenCalled()
    expect(binding.bodyChanged).not.toHaveBeenCalled()
    expect(binding.editorCommitted).not.toHaveBeenCalled()
    expect(mocks.clearPendingLocalEdit).not.toHaveBeenCalled()
  })

  it('host props reach the editor; with no host, none do', () => {
    const onChatSelection = vi.fn()
    field({ host: { onChatSelection } })
    expect(mocks.editorProps.current?.['onChatSelection']).toBe(onChatSelection)
    cleanup()
    field()
    expect(mocks.editorProps.current?.['onChatSelection']).toBeUndefined()
    expect(screen.getByTestId('mic').textContent).toBe('note:note_1:body')
  })

  it('an editor error goes to the panel handler, or to the app error for the key', () => {
    const onEditorError = vi.fn()
    field({ onEditorError })
    ;(mocks.editorProps.current?.['onError'] as (message: string) => void)('bad')
    expect(onEditorError).toHaveBeenCalledWith('bad')
    cleanup()
    field()
    ;(mocks.editorProps.current?.['onError'] as (message: string) => void)('worse')
    expect(mocks.showAppError).toHaveBeenCalledWith(shownAppError({ path: 'note:note_1', message: 'worse' }))
  })
})
