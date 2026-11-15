import { describe, expect, it, vi } from 'vitest'
import { createActionRegistry } from './actionRegistry'
import { lateShellCallbacks, registerShellActions, shellCallbacks, type ShellActionHandlers } from './shellActions'

const ids = [
  'shell.toggle-window-pinned', 'shell.toggle-app-mode', 'shell.run-command', 'shell.open-sidebar-list-tab-menu', 'shell.open-sidebar-tab-menu',
  'shell.open-close-tabs-menu', 'shell.sidebar-new', 'shell.open-browser-extension-installer', 'shell.open-mac-share-installer',
  'shell.open-browser-extension-target', 'shell.open-mac-share-target', 'object.open-kind-panel', 'object.open-link-menu', 'object.open-raw-text',
  'object.open-report-compare', 'object.add-person-to-field', 'object.remove-person-from-field', 'delete.run-set', 'delete.open-linker',
  'shell.move-focused-tab', 'shell.open-focused-raw', 'shell.open-focused-history', 'shell.toggle-focused-pinned', 'shell.open-vault-search',
  'nav.open-list-instance', 'chat.open-menu', 'chat.open-menu-at', 'chat.open-raw', 'object.open-context-menu-for-targets',
  'object.open-context-menu', 'object.create-inline-task', 'object.create-inline-note', 'object.open-raw-json', 'object.open-raw-file',
  'object.open-editable-raw-file', 'object.save-raw-file', 'shell.open-background-job', 'shell.reset-view-state',
  'settings.cancel-mlx-download', 'settings.delete-mlx-model',
  'object.open-panel', 'object.remove', 'object.open-task-draft', 'object.open-transcript-draft', 'task.create-workspace', 'person.rename', 'project.save',
  'vault.open-in-vault', 'project.toggle-tree-collapsed', 'shell.save-all-dirty',
] as const

function handlers() {
  return Object.fromEntries(ids.map((id) => [id, vi.fn()])) as Record<(typeof ids)[number], ReturnType<typeof vi.fn>>
}

describe('shell actions', () => {
  it('each callback runs its id with its arguments', async () => {
    const actions = createActionRegistry({ notify: vi.fn() })
    const h = handlers()
    registerShellActions(actions, h as unknown as ShellActionHandlers)
    const cb = shellCallbacks(actions)
    cb.toggleWindowPinned()
    cb.toggleAppMode()
    cb.openMacShareExtensionInstaller()
    cb.openObjectKindPanel('task', 't1', 'new-group')
    cb.openRawObjectText('T', 's', '/f')
    cb.openReportComparePanel('a', 'b')
    cb.openDeleteLinker('note', 'n1')
    cb.openBrowserExtensionTarget('chrome')
    await cb.runAppCommand('open.settings' as never)
    expect(h['shell.run-command']).toHaveBeenCalledWith({ command: 'open.settings' })
    await vi.waitFor(() => expect(h['delete.open-linker']).toHaveBeenCalledTimes(1))
    expect(h['shell.toggle-window-pinned']).toHaveBeenCalledTimes(1)
    expect(h['shell.toggle-app-mode']).toHaveBeenCalledTimes(1)
    expect(h['shell.open-mac-share-installer']).toHaveBeenCalledTimes(1)
    expect(h['object.open-kind-panel']).toHaveBeenCalledWith({ kind: 'task', id: 't1', mode: 'new-group' })
    expect(h['object.open-raw-text']).toHaveBeenCalledWith({ title: 'T', ownerId: 's', filePath: '/f' })
    expect(h['object.open-report-compare']).toHaveBeenCalledWith({ leftReportId: 'a', rightReportId: 'b' })
    expect(h['delete.open-linker']).toHaveBeenCalledWith({ kind: 'note', id: 'n1' })
    expect(h['shell.open-browser-extension-target']).toHaveBeenCalledWith({ browser: 'chrome' })
  })

  it('the chat menu, raw chat, list-instance and context-menu callbacks run their ids with their arguments', async () => {
    const actions = createActionRegistry({ notify: vi.fn() })
    const h = handlers()
    registerShellActions(actions, h as unknown as ShellActionHandlers)
    const cb = shellCallbacks(actions)
    const event = {} as never
    cb.openObjectChatMenu(event, 'chat', 'c1', 'Chat')
    cb.openObjectChatMenuAt('note', 'n1', 'Note', 1, 2, 'ctx', 'note:n1')
    cb.openRawChatPanel('c1', 'Chat')
    cb.openWorkspaceSectionInstance('tasks', 'new-group')
    cb.openObjectContextMenuForTargets(event, { id: 'i' } as never, [])
    await vi.waitFor(() => expect(h['object.open-context-menu-for-targets']).toHaveBeenCalledTimes(1))
    expect(h['chat.open-menu']).toHaveBeenCalledWith({ event, kind: 'chat', id: 'c1', title: 'Chat' })
    expect(h['chat.open-menu-at']).toHaveBeenCalledWith({ kind: 'note', id: 'n1', title: 'Note', x: 1, y: 2, contextText: 'ctx', ownerPanelId: 'note:n1' })
    expect(h['chat.open-raw']).toHaveBeenCalledWith({ remoteId: 'c1', title: 'Chat' })
    expect(h['nav.open-list-instance']).toHaveBeenCalledWith({ section: 'tasks', mode: 'new-group' })
  })

  it('the dock, raw-file, job, view-reset and mlx callbacks run their ids with their arguments', async () => {
    const actions = createActionRegistry({ notify: vi.fn() })
    const h = handlers()
    registerShellActions(actions, h as unknown as ShellActionHandlers)
    const cb = shellCallbacks(actions)
    await cb.createInlineTask('Call', { projectId: 'p' }, { notShownHere: false } as never)
    await cb.createInlineNote('Body', { projectId: 'p' } as never)
    await cb.openRawJsonPanel('T', 'a.json', { a: 1 })
    await cb.openRawFilePanel('T', 'a.md')
    await cb.openEditableRawFilePanel('T', 'a.md')
    await cb.saveRawFile('a.md', 'new', 'old')
    cb.openBackgroundJobTab({ id: 'j' } as never)
    cb.resetViewState()
    cb.cancelMlxDownload('m1')
    cb.deleteMlxModel('m2')
    await vi.waitFor(() => expect(h['settings.delete-mlx-model']).toHaveBeenCalledWith({ modelId: 'm2' }))
    expect(h['object.create-inline-task']).toHaveBeenCalledWith({ name: 'Call', scope: { projectId: 'p' }, options: { notShownHere: false } })
    expect(h['object.create-inline-note']).toHaveBeenCalledWith({ body: 'Body', scope: { projectId: 'p' }, options: undefined })
    expect(h['object.open-raw-json']).toHaveBeenCalledWith({ title: 'T', path: 'a.json', value: { a: 1 } })
    expect(h['object.open-raw-file']).toHaveBeenCalledWith({ title: 'T', path: 'a.md' })
    expect(h['object.open-editable-raw-file']).toHaveBeenCalledWith({ title: 'T', path: 'a.md' })
    expect(h['object.save-raw-file']).toHaveBeenCalledWith({ filePath: 'a.md', text: 'new', expectedText: 'old' })
    expect(h['shell.open-background-job']).toHaveBeenCalledWith({ job: { id: 'j' } })
    expect(h['shell.reset-view-state']).toHaveBeenCalled()
    expect(h['settings.cancel-mlx-download']).toHaveBeenCalledWith({ modelId: 'm1' })
  })

  it('the delete set returns the handler value, and false once a failure has notified (UI-4)', async () => {
    const notify = vi.fn()
    const actions = createActionRegistry({ notify })
    const h = handlers()
    h['delete.run-set'] = vi.fn().mockResolvedValueOnce(true).mockRejectedValueOnce(new Error('disk'))
    registerShellActions(actions, h as unknown as ShellActionHandlers)
    const cb = shellCallbacks(actions)
    await expect(cb.runDeleteSet('t', [])).resolves.toBe(true)
    await expect(cb.runDeleteSet('t', [])).resolves.toBe(false)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('a second owner of an id throws', () => {
    const actions = createActionRegistry({ notify: vi.fn() })
    registerShellActions(actions, handlers() as unknown as ShellActionHandlers)
    expect(() => registerShellActions(actions, handlers() as unknown as ShellActionHandlers)).toThrow(/already has an owner/)
  })

  it('the draft, panel, remove, rename and save ports run their ids and give back the id\'s value', async () => {
    const actions = createActionRegistry({ notify: vi.fn() })
    const h = handlers()
    h['object.remove'].mockResolvedValue('deleted')
    h['person.rename'].mockResolvedValue('person_1')
    h['project.save'].mockResolvedValue(true)
    registerShellActions(actions, h as unknown as ShellActionHandlers)
    const cb = shellCallbacks(actions)
    const task = { id: 'task_1' } as never
    cb.openTaskDraft(task, { mode: 'new-group' })
    cb.openObjectPanel({ id: 'task:task_1', type: 'task' } as never, 'new-group', 'history')
    await cb.createWorkspaceTask(task, { focus: true })
    expect(h['object.open-task-draft']).toHaveBeenCalledWith({ task, options: { mode: 'new-group' } })
    expect(h['object.open-panel']).toHaveBeenCalledWith({ panel: { id: 'task:task_1', type: 'task' }, mode: 'new-group', navigation: 'history', focusOptions: undefined })
    expect(h['task.create-workspace']).toHaveBeenCalledWith({ task, options: { focus: true } })
    cb.openInVault('vault_b', { kind: 'task', id: 't1' })
    cb.toggleProjectTreeCollapsed('project_1')
    await cb.saveAllDirty()
    expect(h['vault.open-in-vault']).toHaveBeenCalledWith({ vaultId: 'vault_b', request: { kind: 'task', id: 't1' } })
    expect(h['project.toggle-tree-collapsed']).toHaveBeenCalledWith({ id: 'project_1' })
    expect(h['shell.save-all-dirty']).toHaveBeenCalledTimes(1)
    await expect(cb.removeObjects([], 'x')).resolves.toBe('deleted')
    await expect(cb.renamePerson({ personId: 'p' } as never)).resolves.toBe('person_1')
    await expect(cb.saveProjectRecord({ id: 'project_1' } as never)).resolves.toBe(true)
  })

  it('a port whose id has no owner gives its fallback', async () => {
    const cb = shellCallbacks(createActionRegistry({ notify: vi.fn() }))
    await expect(cb.removeObjects([], 'x')).resolves.toBe('cancelled')
    await expect(cb.renamePerson({} as never)).resolves.toBe(false)
    await expect(cb.saveProjectRecord({} as never)).resolves.toBe(false)
  })
})

describe('lateShellCallbacks', () => {
  it('runs the id on the registry the ref holds when the callback is called, and throws before it is set', async () => {
    const ref: { current: ReturnType<typeof createActionRegistry> | undefined } = { current: undefined }
    const late = lateShellCallbacks(ref)
    expect(() => late.resetViewState()).toThrow(/not ready/)
    ref.current = createActionRegistry({ notify: vi.fn() })
    const h = handlers()
    registerShellActions(ref.current, h as unknown as ShellActionHandlers)
    late.resetViewState()
    await Promise.resolve()
    expect(h['shell.reset-view-state']).toHaveBeenCalledTimes(1)
  })
})
