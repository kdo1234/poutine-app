import { serializeWorkspaceObject } from '../domain/objectYaml'
import { recordWithDefaults } from '../domain/newRecord'

export const testCreatedAt = '2026-05-10T10:00:00.000Z'

export function taskToml(fields: {
  id: string
  name: string
  status?: 'new' | 'open' | 'done'
  assignees?: string[]
  projectId?: string
  parentTaskId?: string
  sequence?: number
  updatedAt?: string
}) {
  return serializeWorkspaceObject('task', recordWithDefaults('task', {
    id: fields.id,
    name: fields.name,
    status: fields.status ?? 'open',
    assignees: fields.assignees ?? [],
    projectId: fields.projectId,
    parentTaskId: fields.parentTaskId,
    sequence: fields.sequence,
    urgent: false,
    createdAt: testCreatedAt,
    updatedAt: fields.updatedAt ?? testCreatedAt,
  }), { preserveUnknownFrom: null })
}

export function personToml(fields: {
  id: string
  firstName?: string
  lastName?: string
  updatedAt?: string
}) {
  return serializeWorkspaceObject('person', recordWithDefaults('person', {
    id: fields.id,
    firstName: fields.firstName ?? '',
    lastName: fields.lastName ?? '',
    createdAt: testCreatedAt,
    updatedAt: fields.updatedAt ?? testCreatedAt,
  }), { preserveUnknownFrom: null })
}

export function projectToml(fields: {
  id: string
  name: string
  ownerId?: string
  parentProjectId?: string
  system?: boolean
  updatedAt?: string
}) {
  return serializeWorkspaceObject('project', recordWithDefaults('project', {
    id: fields.id,
    name: fields.name,
    description: '',
    ownerId: fields.ownerId,
    parentProjectId: fields.parentProjectId,
    system: fields.system,
    members: [],
    createdAt: testCreatedAt,
    updatedAt: fields.updatedAt ?? testCreatedAt,
  }), { preserveUnknownFrom: null })
}
