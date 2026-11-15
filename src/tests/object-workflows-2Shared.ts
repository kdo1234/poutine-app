import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { findLatestWorkspaceGroup, installWorkspaceApi } from '../test/appTestUtils'
import { openSidebarSection } from './objectWorkflowTestHelpers'
import { vaultTextWriteCalls } from '../test/vaultTextWrites'

export function writtenPersonIdFor(api: { writeFile: { mock: { calls: unknown[][] } } }, firstName: string) {
  const personWrite = (vaultTextWriteCalls(api) as Array<[string, string]>).find(([path, text]) => String(path).startsWith('/vault/person/') && String(text).includes(`firstName = "${firstName}"`))
  return /^id = "([^"]+)"/m.exec(personWrite?.[1] ?? '')?.[1] ?? '<no person write>'
}

export const testCreatedAt = '2026-05-10T10:00:00.000Z'

export function taskToml(fields: {
  id: string
  name: string
  assignees?: string[]
  parentTaskId?: string
  sequence?: number
  transcriptId?: string
  updatedAt?: string
}) {
  const lines = [
    'format = "poutine.task.v1"',
    `id = ${JSON.stringify(fields.id)}`,
    `createdAt = ${JSON.stringify(testCreatedAt)}`,
    `updatedAt = ${JSON.stringify(fields.updatedAt ?? testCreatedAt)}`,
    `name = ${JSON.stringify(fields.name)}`,
    'status = "open"',
    `assignees = ${JSON.stringify(fields.assignees ?? [])}`,
    'urgent = false',
  ]
  if (fields.sequence !== undefined) lines.push(`sequence = ${fields.sequence}`)
  if (fields.parentTaskId) lines.push(`parentTaskId = ${JSON.stringify(fields.parentTaskId)}`)
  if (fields.transcriptId) lines.push(`transcriptId = ${JSON.stringify(fields.transcriptId)}`)
  return lines.join('\n')
}

export function personToml(fields: {
  id: string
  firstName?: string
  lastName?: string
  name?: string
  updatedAt?: string
}) {
  const lines = [
    'format = "poutine.person.v1"',
    `id = ${JSON.stringify(fields.id)}`,
  ]
  if (fields.firstName !== undefined) lines.push(`firstName = ${JSON.stringify(fields.firstName)}`)
  if (fields.lastName !== undefined) lines.push(`lastName = ${JSON.stringify(fields.lastName)}`)
  if (fields.name !== undefined) lines.push(`name = ${JSON.stringify(fields.name)}`)
  lines.push(
    `createdAt = ${JSON.stringify(testCreatedAt)}`,
    `updatedAt = ${JSON.stringify(fields.updatedAt ?? testCreatedAt)}`,
  )
  return lines.join('\n')
}

export function findProjectWrite(api: ReturnType<typeof installWorkspaceApi>, name: string) {
  const call = vaultTextWriteCalls(api).find(([path, content]) =>
    String(path).startsWith('/vault/project/project_')
    && String(content).includes('format = "poutine.project.v1"')
    && String(content).includes(`name = ${JSON.stringify(name)}`),
  )
  if (!call) return null
  const id = /\/vault\/project\/(project_[a-z0-9_]+)\.toml$/u.exec(String(call[0]))?.[1] ?? ''
  return { path: String(call[0]), content: String(call[1]), id }
}

export async function openTaskList(user: ReturnType<typeof userEvent.setup>) {
  await openSidebarSection(user, /^tasks$/i)
}

export async function openTranscriptList(user: ReturnType<typeof userEvent.setup>) {
  await openSidebarSection(user, /^transcripts$/i)
}

export async function openNewTranscriptPanel(user: ReturnType<typeof userEvent.setup>) {
  await openTranscriptList(user)
  await user.click(await screen.findByRole('button', { name: /new transcript/i }))
  return findLatestWorkspaceGroup()
}
