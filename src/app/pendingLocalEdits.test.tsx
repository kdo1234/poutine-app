import { render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseWorkspaceObjectForKind, serializeWorkspaceObject } from '../domain/objectYaml'
import type { NoteRecord } from '../domain/types'
import { loadVaultFiles, saveWorkspaceObject } from '../services/vault'
import { adoptDiskBasesForCleanObjects } from '../services/vaultObjectBaseRevisions'
import { createTestVault, seededNote } from '../test/testVaultFactory'
import { incomingObjectHasDirtyDraft } from './dirtyBaseTracking'
import { clearAllPendingLocalEdits, clearPendingLocalEdit, hasPendingLocalEdit, markPendingLocalEdit, usePendingLocalEditTracking } from './pendingLocalEdits'

afterEach(() => {
  Reflect.deleteProperty(window, 'poutine')
  clearAllPendingLocalEdits()
  vi.useRealTimers()
})

describe('pending local edits (keystrokes not yet committed by the editor debounce)', () => {
  it('type → external write within the debounce window → save keeps the external text', async () => {
    const vault = createTestVault({ objects: [{ kind: 'note', object: seededNote({ id: 'note_abcd1234', body: 'Plan\n\nfirst line' }) }] })
    vault.installElectronApi()
    const path = `${vault.root}/note/note_abcd1234.md`
    const opened = (await loadVaultFiles(vault.root, [path])).objects[0] as NoteRecord
    await saveWorkspaceObject(vault.root, 'note', { ...opened, body: 'Plan\n\nfirst line edited' })
    const inApp = { ...opened, body: 'Plan\n\nfirst line edited' }

    // 1. A keystroke lands in the editor; its 300 ms debounce has not committed a draft yet.
    markPendingLocalEdit(vault.root, 'note_abcd1234')
    // 2. Within that window another editor rewrites the file and the watcher reloads it.
    vault.writeFile('note/note_abcd1234.md', serializeWorkspaceObject('note', { ...inApp, body: 'Plan\n\nfirst line edited\n- [ ] EXTERNAL' }, { preserveUnknownFrom: null }))
    const reloaded = (await loadVaultFiles(vault.root, [path])).objects
    adoptDiskBasesForCleanObjects(vault.root, reloaded, incomingObjectHasDirtyDraft([inApp], {}, vault.root))
    // 3. The debounce fires and the keystrokes (typed on the pre-reload text) are saved.
    await saveWorkspaceObject(vault.root, 'note', { ...inApp, body: 'Typed Plan\n\nfirst line edited' })

    const onDisk = (parseWorkspaceObjectForKind(vault.readFile('note/note_abcd1234.md'), 'note') as NoteRecord).body
    expect(onDisk).toContain('- [ ] EXTERNAL')
    expect(onDisk).toContain('Typed Plan')
  })

  it('marks the object dirty synchronously on beforeinput in the editor and clears it when committed or idle', () => {
    vi.useFakeTimers()
    function Harness() {
      const [element, setElement] = useState<HTMLDivElement | null>(null)
      usePendingLocalEditTracking(element, '/vault', 'note_abcd1234')
      return <div ref={setElement}><div contentEditable data-testid="editor" /></div>
    }
    const { getByTestId } = render(<Harness />)
    getByTestId('editor').dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'a' }))
    expect(hasPendingLocalEdit('/vault', 'note_abcd1234')).toBe(true)
    clearPendingLocalEdit('/vault', 'note_abcd1234')
    expect(hasPendingLocalEdit('/vault', 'note_abcd1234')).toBe(false)
    getByTestId('editor').dispatchEvent(new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'b' }))
    vi.advanceTimersByTime(5_000)
    expect(hasPendingLocalEdit('/vault', 'note_abcd1234')).toBe(false)
  })

  it('keys a pending edit by vault: typing in one vault\'s note leaves the same id in another vault clean', () => {
    markPendingLocalEdit('/vault-a', 'note_same1234')
    expect(hasPendingLocalEdit('/vault-a', 'note_same1234')).toBe(true)
    expect(hasPendingLocalEdit('/vault-b', 'note_same1234')).toBe(false)
  })
})
