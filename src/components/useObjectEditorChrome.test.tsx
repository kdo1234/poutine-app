import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { useObjectEditorChrome } from './useObjectEditorChrome'
import type { WorkspaceOpenMode } from '../app/types'
import * as notices from '../app/appNoticeStore'
import { at } from '../test/at';

describe('useObjectEditorChrome', () => {
  it('opens references through the click mapping without focusing or bubbling through the parent field', () => {
    const onOpen = vi.fn()
    const parentClick = vi.fn()

    function Harness() {
      const { renderReferenceOpenButton } = useObjectEditorChrome({
        workspaceReady: true,
        beginObjectReferenceDrag: vi.fn(),
        copyText: vi.fn(),
        openObjectHistoryPanel: vi.fn(),
        openObjectChatMenu: vi.fn(),
      })

      return (
        <div onClick={parentClick}>
          {renderReferenceOpenButton('Open project Inbox', { kind: 'project', id: 'project_inbox', title: 'Inbox' }, (mode: WorkspaceOpenMode) => onOpen(mode))}
        </div>
      )
    }

    render(<Harness />)

    const button = screen.getByRole('button', { name: 'Open project Inbox' })
    fireEvent.click(button)
    expect(onOpen).toHaveBeenLastCalledWith('new-group')
    fireEvent.click(button, { metaKey: true })
    expect(onOpen).toHaveBeenLastCalledWith('same-group-background')
    expect(parentClick).not.toHaveBeenCalled()
  })

  it('Discard Changes reads the file first, then discards the draft in one step with the editors switching to it', async () => {
    const user = userEvent.setup()
    const calls: string[] = []
    const reloaded = { id: 'note_abcd1234', body: 'From disk' }
    let resolveReload: (value: unknown) => void = () => undefined
    const reloadObjectFromDisk = vi.fn(() => new Promise((resolve) => { resolveReload = resolve }))

    function Harness() {
      const { renderObjectHeaderActions } = useObjectEditorChrome({
        workspaceReady: true,
        beginObjectReferenceDrag: vi.fn(),
        copyText: vi.fn(),
        openObjectHistoryPanel: vi.fn(),
        openObjectChatMenu: vi.fn(),
        clearObjectDraft: (key) => calls.push(`clear:${key}`),
        clearDirtyDraftBaseChanged: (id) => calls.push(`base:${id}`),
        reloadObjectFromDisk: (kind, id) => {
          calls.push(`reload:${kind}:${id}`)
          return reloadObjectFromDisk()
        },
      })
      return renderObjectHeaderActions({
        kind: 'note',
        objectKey: 'note_abcd1234',
        save: vi.fn(),
        saved: true,
        state: { dirty: true, valid: true, dirtyDraftBaseChanged: true },
        draftReload: {
          beforeDiscard: () => calls.push('before'),
          reloaded: (object) => calls.push(`reloaded:${(object as { body: string } | null)?.body}`),
        },
      })
    }

    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Discard Changes' }))
    // Nothing is discarded while the file is being read.
    expect(calls).toEqual(['reload:note:note_abcd1234'])
    resolveReload(reloaded)
    await waitFor(() => expect(calls).toEqual([
      'reload:note:note_abcd1234',
      'before',
      'clear:note_abcd1234',
      'base:note_abcd1234',
      'reloaded:From disk',
    ]))
  })

  it('a rejected reload is reported and does not clear the draft', async () => {
    const user = userEvent.setup()
    const calls: string[] = []
    const reported = vi.spyOn(notices, 'reportUiPromiseFailure').mockImplementation(() => undefined as never)
    function Harness() {
      const { renderObjectHeaderActions } = useObjectEditorChrome({
        workspaceReady: true,
        beginObjectReferenceDrag: vi.fn(),
        copyText: vi.fn(),
        openObjectHistoryPanel: vi.fn(),
        openObjectChatMenu: vi.fn(),
        clearObjectDraft: (key) => calls.push(`clear:${key}`),
        clearDirtyDraftBaseChanged: (id) => calls.push(`base:${id}`),
        reloadObjectFromDisk: () => {
          calls.push('reload:note:note_abcd1234')
          return Promise.reject(new Error('unreadable'))
        },
      })
      return renderObjectHeaderActions({
        kind: 'note',
        objectKey: 'note_abcd1234',
        save: vi.fn(),
        saved: true,
        state: { dirty: true, valid: true, dirtyDraftBaseChanged: true },
        draftReload: {
          beforeDiscard: () => calls.push('before'),
          reloaded: () => calls.push('reloaded'),
        },
      })
    }
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Discard Changes' }))
    await waitFor(() => expect(reported).toHaveBeenCalledWith(expect.any(Error)))
    expect(calls).toEqual(['reload:note:note_abcd1234'])
  })

  it('tells the panel after a field undo', async () => {
    const user = userEvent.setup()
    const undo = vi.fn()
    const onFieldUndone = vi.fn()
    function Harness() {
      const { renderObjectHeaderActions } = useObjectEditorChrome({
        workspaceReady: true,
        beginObjectReferenceDrag: vi.fn(),
        copyText: vi.fn(),
        openObjectHistoryPanel: vi.fn(),
        openObjectChatMenu: vi.fn(),
        canUndoObjectFieldChange: () => true,
        undoObjectFieldChange: undo,
      })
      return renderObjectHeaderActions({ kind: 'note', objectKey: 'note_abcd1234', save: vi.fn(), saved: true, state: { dirty: true, valid: true }, onFieldUndone })
    }
    render(<Harness />)
    await user.click(screen.getByRole('button', { name: 'More actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Undo field change' }))
    expect(undo).toHaveBeenCalledWith('note_abcd1234')
    expect(onFieldUndone).toHaveBeenCalledTimes(1)
    expect(undo.mock.invocationCallOrder[0]).toBeLessThan(at(onFieldUndone.mock.invocationCallOrder, 0))
  })
})
