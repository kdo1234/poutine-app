import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ObjectDetailPanel } from '../ObjectDetailPanel'
import { RawPanel, rawFileChangedOnDiskMessage } from './RawPanel'
import type { WorkspacePanel } from '../../app/types'
import type { RenderPanelShellOptions } from '../../app/renderPanelShell'

function renderRawPanel(
  panel: Extract<WorkspacePanel, { type: 'raw' }>,
  overrides: Partial<Parameters<typeof RawPanel>[0]['deps']> = {},
) {
  return render(
    <RawPanel
      panel={panel}
      deps={{
        readRawFile: vi.fn(async () => ({ status: 'present' as const, text: panel.text })),
        subscribeRawFileChanged: () => () => {},
        rawPathForObject: (kind, id) => `/vault/${kind}/${id}.toml`,
        copyText: vi.fn(),
        renderPanelShell: (
          shellPanel,
          title,
          _icon,
          children,
          kindLabel,
          _rawAction,
          headerActions,
          headerMeta,
          _showExpandAction,
          options: RenderPanelShellOptions = {},
        ) => (
          <ObjectDetailPanel
            key={shellPanel.id}
            title={title}
            kindLabel={kindLabel}
            actions={headerActions}
            metadata={headerMeta}
            bodyRole={options.bodyRole}
            bodyClassName={options.bodyClassName}
          >
            {children}
          </ObjectDetailPanel>
        ),
        ...overrides,
      }}
    />,
  )
}

describe('RawPanel', () => {
  it('uses the full-height raw panel body class', async () => {
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: 'raw:task_1',
      vaultId: 'vault_test',
      type: 'raw',
      title: 'Raw task',
      text: 'title: Task',
      sourceId: 'task:task_1',
      filePath: 'task/task_1.md',
    }

    renderRawPanel(panel)

    expect(await screen.findByLabelText('Raw object text')).toHaveClass('raw-text-viewer')
    const region = screen.getByRole('region', { name: 'Raw task' })
    expect(region.querySelector('.panel-body')).toHaveClass('panel-body-raw')
    expect(region.querySelector('.panel-body')).not.toHaveClass('panel-body-edge-to-edge')
    expect(screen.getByLabelText('Raw object text')).toHaveClass('raw-text-viewer')
  })

  it('shows the file path as the body\'s first row, with a reachable Copy action at its end', async () => {
    const copyText = vi.fn()
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: 'raw:task_1',
      vaultId: 'vault_test',
      type: 'raw',
      title: 'Raw task',
      text: 'title: Task',
      sourceId: 'task:task_1',
      filePath: 'task/task_1.md',
    }

    renderRawPanel(panel, { copyText })

    await screen.findByLabelText('Raw object text')
    const pathRow = screen.getByRole('group', { name: 'Raw file path' })
    expect(pathRow).toHaveTextContent('task/task_1.md')
    // Rendered by the real panel shell: in the body, above the raw text, not dropped as header metadata.
    const body = screen.getByRole('region', { name: 'Raw task' }).querySelector('.panel-body')
    expect(body).toContainElement(pathRow)
    expect(pathRow.compareDocumentPosition(screen.getByLabelText('Raw object text')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // Drawn at the end of the path (hover-actions.css), not under it over the raw text, and in the tab order.
    const copy = within(pathRow).getByRole('button', { name: 'Copy file path' })
    expect(copy).toHaveClass('hover-action-layer', 'hover-action-inline')
    expect(copy).not.toHaveAttribute('tabindex', '-1')
    expect(pathRow.getAttribute('style')).toBeNull()

    await userEvent.setup().click(copy)
    expect(copyText).toHaveBeenCalledWith('task/task_1.md')
  })

  it('shows the path row above the editor in editable mode and disables Copy without a path', async () => {
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      vaultId: 'vault_test',
      id: 'raw:file:merge',
      type: 'raw',
      title: 'Manual merge',
      text: 'A',
      sourceId: 'file:merge',
      editable: true,
    }

    renderRawPanel(panel)

    const pathRow = screen.getByRole('group', { name: 'Raw file path' })
    expect(pathRow).toHaveTextContent('No file path')
    expect(within(pathRow).getByRole('button', { name: 'Copy file path' })).toBeDisabled()
    expect(await screen.findByLabelText('Raw object text')).toBeInTheDocument()
  })

  it('edits and saves raw files when opened in editable mode', async () => {
    const saveRawFile = vi.fn(async () => undefined)
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      vaultId: 'vault_test',
      id: 'raw:file:/vault/.poutine/sync/conflicts/tasks.toml.manual-merge.txt',
      type: 'raw',
      title: 'Manual merge task/shared.toml',
      text: '<<<<<<< local\nA\n=======\nB\n>>>>>>> remote\n',
      sourceId: 'file:/vault/.poutine/sync/conflicts/tasks.toml.manual-merge.txt',
      filePath: '/vault/.poutine/sync/conflicts/tasks.toml.manual-merge.txt',
      editable: true,
    }

    renderRawPanel(panel, { saveRawFile })

    const editor = await screen.findByLabelText('Raw object text')
    expect(editor).toHaveValue(panel.text)
    // UI-3: Save is a durable action, so it lives in the panel header's More actions menu, not the body.
    const region = screen.getByRole('region', { name: panel.title })
    const user = userEvent.setup()
    const moreActions = within(screen.getByRole('group', { name: 'Panel actions' })).getByRole('button', { name: 'More actions' })
    expect(region.querySelector('.panel-body')).not.toContainElement(moreActions)
    expect(screen.queryByRole('button', { name: 'Save raw file' })).not.toBeInTheDocument()
    await user.click(moreActions)
    expect(screen.getByRole('menuitem', { name: 'Save raw file' })).toBeDisabled()
    await user.click(moreActions)
    fireEvent.change(editor, { target: { value: 'merged content\n' } })
    await user.click(moreActions)
    const save = screen.getByRole('menuitem', { name: 'Save raw file' })
    expect(region.querySelector('.panel-body')).not.toContainElement(save)
    expect(save).toBeEnabled()
    await user.click(save)

    await waitFor(() => expect(saveRawFile).toHaveBeenCalledWith(panel.filePath, 'merged content\n', panel.text))
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    await user.click(moreActions)
    expect(screen.getByRole('menuitem', { name: 'Save raw file' })).toBeDisabled()
  })

  it('shows no header Save on a read-only raw panel', async () => {
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: 'raw:task_1',
      vaultId: 'vault_test',
      type: 'raw',
      title: 'Raw task',
      text: 'title: Task',
      sourceId: 'task:task_1',
      filePath: 'task/task_1.md',
    }

    renderRawPanel(panel, { saveRawFile: vi.fn() })

    await screen.findByLabelText('Raw object text')
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Save raw file' })).not.toBeInTheDocument()
  })

  // SD5: Raw shows the file's bytes, read when the panel opens, never the object re-serialized
  // or the text the tab captured last session.
  it('shows exactly the bytes on disk: a hand-written file keeps its comments and spacing', async () => {
    const onDisk = '# my own notes\r\nformat = "poutine.task.v1"\r\ntitle   =   "Call Maya"    # keep this\r\n\r\n\r\n[extra]\r\n  key="v"\r\n'
    const readRawFile = vi.fn(async () => ({ status: 'present' as const, text: onDisk }))
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: 'raw:task_1', vaultId: 'vault_test', type: 'raw', title: 'Raw task',
      text: 'format = "poutine.task.v1"\ntitle = "Call Maya"\n', sourceId: 'task_1', filePath: '/vault/task/task_1.toml',
    }

    renderRawPanel(panel, { readRawFile })

    expect((await screen.findByLabelText('Raw object text')).textContent).toBe(onDisk)
    expect(readRawFile).toHaveBeenCalledWith('/vault/task/task_1.toml')
  })

  it('shows a note, not a re-serialized object, for an object with no file on disk yet', async () => {
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: 'raw:task_2', vaultId: 'vault_test', type: 'raw', title: 'Raw task', text: '', sourceId: 'task_2', filePath: '/vault/task/task_2.toml',
    }

    renderRawPanel(panel, { readRawFile: vi.fn(async () => ({ status: 'absent' as const })) })

    expect((await screen.findByLabelText('Raw object text')).textContent).toBe('No file on disk yet.')
  })

  it('shows a conflict copy\'s remote side as opened, not the object file it names', async () => {
    const readRawFile = vi.fn(async () => ({ status: 'present' as const, text: 'the local file' }))
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: 'raw:file:/vault/.poutine/sync/conflicts/dev_task.json', vaultId: 'vault_test', type: 'raw', title: 'Remote copy',
      text: 'title = "the remote side"\n', sourceId: 'file:/vault/.poutine/sync/conflicts/dev_task.json', filePath: 'task/task_1.toml',
    }

    renderRawPanel(panel, { readRawFile })

    expect((await screen.findByLabelText('Raw object text')).textContent).toBe('title = "the remote side"\n')
    expect(readRawFile).not.toHaveBeenCalled()
  })

  it('saves against the bytes it read, and refuses when the file changed on disk since (STORE-4)', async () => {
    const path = '/vault/settings/members.yaml'
    const files = new Map([[path, 'members: []  # opened\n']])
    const readRawFile = vi.fn(async (filePath: string) => ({ status: 'present' as const, text: files.get(filePath)! }))
    // The write coordinator's compare-before-write (vaultWriteCoordinator.test.ts pins the real one).
    const saveRawFile = vi.fn(async (filePath: string, text: string, expectedText: string) => {
      if (files.get(filePath) !== expectedText) throw new Error('This file changed on disk since it was opened.')
      files.set(filePath, text)
    })
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: `raw:file:${path}`, vaultId: 'vault_test', type: 'raw', title: 'Members',
      text: 'members: []  # captured last session\n', sourceId: `file:${path}`, filePath: path, editable: true,
    }

    renderRawPanel(panel, { readRawFile, saveRawFile })
    const user = userEvent.setup()
    const editor = await screen.findByLabelText('Raw object text')
    expect(editor).toHaveValue('members: []  # opened\n')
    const saveWith = async (value: string) => {
      fireEvent.change(editor, { target: { value } })
      await user.click(within(screen.getByRole('group', { name: 'Panel actions' })).getByRole('button', { name: 'More actions' }))
      await user.click(screen.getByRole('menuitem', { name: 'Save raw file' }))
    }

    files.set(path, 'members: [person_bob]\n')
    await saveWith('members: [person_me]\n')
    expect(await screen.findByText('This file changed on disk since it was opened.')).toBeInTheDocument()
    expect(saveRawFile).toHaveBeenCalledWith(path, 'members: [person_me]\n', 'members: []  # opened\n')
    expect(files.get(path)).toBe('members: [person_bob]\n')

    files.set(path, 'members: []  # opened\n')
    await saveWith('members: [person_me]\n')
    expect(await screen.findByText('Saved.')).toBeInTheDocument()
    expect(files.get(path)).toBe('members: [person_me]\n')
  })

  it('re-reads the file when the watcher reports it changed: a clean draft shows the new bytes, a dirty one is kept and says so', async () => {
    const path = '/vault/settings/members.yaml'
    const files = new Map([[path, 'members: []\n']])
    const readRawFile = vi.fn(async (filePath: string) => ({ status: 'present' as const, text: files.get(filePath)! }))
    const listeners = new Set<() => void>()
    const subscribeRawFileChanged = vi.fn((filePath: string, onChange: () => void) => {
      expect(filePath).toBe(path)
      listeners.add(onChange)
      return () => { listeners.delete(onChange) }
    })
    const changeOnDisk = (text: string) => {
      files.set(path, text)
      for (const listener of listeners) listener()
    }
    const saveRawFile = vi.fn(async (filePath: string, text: string, expectedText: string) => {
      if (files.get(filePath) !== expectedText) throw new Error('This file changed on disk since it was opened.')
      files.set(filePath, text)
    })
    const panel: Extract<WorkspacePanel, { type: 'raw' }> = {
      id: `raw:file:${path}`, vaultId: 'vault_test', type: 'raw', title: 'Members',
      text: '', sourceId: `file:${path}`, filePath: path, editable: true,
    }
    const view = renderRawPanel(panel, { readRawFile, subscribeRawFileChanged, saveRawFile })
    const user = userEvent.setup()
    expect(await screen.findByLabelText('Raw object text')).toHaveValue('members: []\n')
    const moreActions = () => user.click(within(screen.getByRole('group', { name: 'Panel actions' })).getByRole('button', { name: 'More actions' }))

    // Clean draft: the new bytes replace it.
    changeOnDisk('members: [person_bob]\n')
    await waitFor(() => expect(screen.getByLabelText('Raw object text')).toHaveValue('members: [person_bob]\n'))

    // Dirty draft: kept, the change is said, Save is off until a reload.
    fireEvent.change(screen.getByLabelText('Raw object text'), { target: { value: 'members: [person_me]\n' } })
    changeOnDisk('members: [person_carol]\n')
    expect(await screen.findByText(rawFileChangedOnDiskMessage)).toBeInTheDocument()
    expect(screen.getByLabelText('Raw object text')).toHaveValue('members: [person_me]\n')
    await moreActions()
    expect(screen.getByRole('menuitem', { name: 'Save raw file' })).toBeDisabled()
    await user.click(screen.getByRole('menuitem', { name: 'Reload from disk' }))
    await waitFor(() => expect(screen.getByLabelText('Raw object text')).toHaveValue('members: [person_carol]\n'))
    expect(screen.queryByText(rawFileChangedOnDiskMessage)).not.toBeInTheDocument()
    expect(saveRawFile).not.toHaveBeenCalled()
    expect(files.get(path)).toBe('members: [person_carol]\n')

    view.unmount()
    expect(listeners.size).toBe(0)
  })
})
