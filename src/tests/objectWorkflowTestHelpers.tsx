import { act, screen, waitFor } from '@testing-library/react'
import type userEvent from '@testing-library/user-event'
import { vi } from 'vitest'
import { serializeWorkspaceObject } from '../domain/objectYaml'
import type { TestVault } from '../test/testVaultFactory'
import { waitForAppReady } from '../test/appTestUtils'
import { recordWithDefaults } from '../domain/newRecord'

export function projectFile(id: string, name: string, members: string[] = []) {
  return serializeWorkspaceObject('project', recordWithDefaults('project', {
    id,
    name,
    description: '',
    members,
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-10T10:00:00.000Z',
  }), { preserveUnknownFrom: null })
}

export function personFile(id: string, firstName: string, lastName = '') {
  return serializeWorkspaceObject('person', recordWithDefaults('person', {
    id,
    firstName,
    lastName,
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt: '2026-05-10T10:00:00.000Z',
  }), { preserveUnknownFrom: null })
}

export function taskFile(id: string, name: string, assignees: string[] = [], parentTaskId = '', updatedAt = '2026-05-10T10:00:00.000Z') {
  return serializeWorkspaceObject('task', recordWithDefaults('task', {
    id,
    name,
    status: 'open',
    assignees,
    parentTaskId: parentTaskId || undefined,
    urgent: false,
    createdAt: '2026-05-10T10:00:00.000Z',
    updatedAt,
  }), { preserveUnknownFrom: null })
}

export function noteFile(id: string, body: string, updatedAt = '2026-05-10T10:00:00.000Z') {
  return [
    '+++',
    'format = "poutine.note.v1"',
    `id = ${JSON.stringify(id)}`,
    'createdAt = 2026-05-10T10:00:00.000Z',
    `updatedAt = ${updatedAt}`,
    'pinned = false',
    'archived = false',
    'sequence = 0',
    'people = []',
    'sourceQuoteText = ""',
    '+++',
    '',
    body,
  ].join('\n')
}

/** A routine's file, run by another device. */
export function routineFile(id: string, name: string, runsOnDeviceId: string) {
  return [
    'format = "poutine.routine.v1"',
    `id = ${JSON.stringify(id)}`,
    'createdAt = 2026-05-10T10:00:00.000Z',
    'updatedAt = 2026-05-10T10:00:00.000Z',
    'pinned = false',
    'archived = false',
    `name = ${JSON.stringify(name)}`,
    'cron = "0 5 * * *"',
    'enabled = false',
    'actionType = "prompt"',
    'prompt = "Say hello."',
    `runsOnDeviceId = ${JSON.stringify(runsOnDeviceId)}`,
    '',
  ].join('\n')
}

/** A routine run's report file (a report is made by a run, never from the sidebar). */
export function reportFile(id: string, title: string, body: string) {
  return [
    '+++',
    'format = "poutine.report.v1"',
    `id = ${JSON.stringify(id)}`,
    `title = ${JSON.stringify(title)}`,
    'createdAt = 2026-05-10T10:00:00.000Z',
    'updatedAt = 2026-05-10T10:00:00.000Z',
    'generatedAt = 2026-05-10T10:00:00.000Z',
    'status = "ok"',
    'pinned = false',
    'archived = false',
    '+++',
    '',
    body,
  ].join('\n')
}

export async function enableAdvancedMode(user: ReturnType<typeof userEvent.setup>) {
  await waitForAppReady()
  await user.click(await screen.findByRole('button', { name: /switch to advanced mode/i }))
}

export async function openSidebarSection(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await waitFor(() => {
    const button = screen.getByRole('button', { name }) as HTMLButtonElement
    if (button.disabled) throw new Error(`Sidebar section ${name} is disabled`)
  })
  await user.click(screen.getByRole('button', { name }))
}

export async function saveCurrentObject(_user: ReturnType<typeof userEvent.setup>) {
  await act(async () => {
    await window.poutineTest?.flushDirtyObjects?.()
    await Promise.resolve()
  })
}

export async function seedVaultFiles(api: { __vault: TestVault }, files: Record<string, string | Uint8Array>) {
  for (const [path, content] of Object.entries(files)) {
    api.__vault.writeFile(path.replace(/^\/vault\/?/u, ''), content)
  }
  await api.__vault.rebuildIndex()
}

export function dragDataTransfer() {
  const dragData = new Map<string, string>()
  return {
    effectAllowed: 'none',
    dropEffect: 'none',
    setData: vi.fn((type: string, value: string) => dragData.set(type, value)),
    getData: vi.fn((type: string) => dragData.get(type) ?? ''),
  }
}
