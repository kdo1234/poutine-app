import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DeviceClassContext } from '../app/deviceClassContext'
import type { DeviceClass } from '../app/deviceClass'
import { MarkdownBodyEditor } from './MarkdownBodyEditor'

// Real MDXEditor/Lexical stack. The editor keeps a module-level draft cache keyed by note id.
let noteSequence = 0

async function renderEditor(value: string, options: { deviceClass?: DeviceClass; disabled?: boolean } = {}) {
  const view = render(
    <DeviceClassContext.Provider value={options.deviceClass ?? 'iphone'}>
      <MarkdownBodyEditor value={value} disabled={options.disabled} vaultPath="/tmp/poutine-test-vault" noteId={`note_placeholder_${++noteSequence}`} onChange={vi.fn()} />
    </DeviceClassContext.Provider>,
  )
  await waitFor(() => {
    if (!view.container.querySelector('[contenteditable]')) throw new Error('editor not ready')
  })
  return view
}

describe('MarkdownBodyEditor Rename target', () => {
  it('marks only the editor that is given renameTarget (a note body, whose first line is the title) as the Rename target', async () => {
    const note = render(
      <DeviceClassContext.Provider value="mac">
        <MarkdownBodyEditor value="# Title" renameTarget vaultPath="/tmp/poutine-test-vault" noteId="note_rename_target" onChange={vi.fn()} ariaLabel="Body" />
      </DeviceClassContext.Provider>,
    )
    await waitFor(() => expect(note.container.querySelector('[contenteditable]')).not.toBeNull())
    expect(note.container.querySelector('.markdown-body-editor')).toHaveAttribute('data-rename-target', 'true')
    note.unmount()
    const plain = await renderEditor('Plain body')
    expect(plain.container.querySelector('[data-rename-target]')).toBeNull()
  })
})

describe('MarkdownBodyEditor empty-body placeholder', () => {
  it('shows "Start writing…" in an empty editable body on iPhone and Mac', async () => {
    await renderEditor('')
    expect(await screen.findByText('Start writing…')).toBeInTheDocument()
    await renderEditor('', { deviceClass: 'mac' })
    expect(await screen.findAllByText('Start writing…')).toHaveLength(2)
  })

  it('hides the placeholder once the body has content or when the editor is read-only', async () => {
    await renderEditor('Existing body')
    await renderEditor('', { disabled: true })
    await waitFor(() => expect(screen.getAllByText('Existing body').length).toBeGreaterThan(0))
    expect(screen.queryByText('Start writing…')).not.toBeInTheDocument()
  })

  it('hides the placeholder for a checklist note', async () => {
    await renderEditor('# Launch checklist\n\nEverything that has to happen before we announce.\n\n- [x] Freeze the feature list\n- [ ] Final QA pass\n')
    await waitFor(() => expect(screen.getAllByText('Freeze the feature list').length).toBeGreaterThan(0))
    expect(screen.queryByText('Start writing…')).not.toBeInTheDocument()
  })
})
