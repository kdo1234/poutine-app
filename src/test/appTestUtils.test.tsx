import { recordWithDefaults } from '../domain/newRecord'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  expectPreviewRow,
  expectReferenceField,
  fakeVaultWriteCoordinator,
  mockObjectReferenceResolver,
  mockVaultRegistry,
} from './appTestUtils'

describe('UI component strategy test utilities', () => {
  it('asserts shared preview rows and reference fields', () => {
    render(
      <>
        <button type="button" className="dock-row">Review launch plan</button>
        <label className="schema-icon-control">
          Project
          <input aria-label="Project" />
        </label>
      </>,
    )

    expect(expectPreviewRow('Review launch plan')).toHaveClass('dock-row')
    expect(expectReferenceField('Project')).toBe(screen.getByLabelText('Project'))
  })

  it('builds vault registry and object reference resolver mocks', () => {
    const registry = mockVaultRegistry([{ id: 'vault_main', name: 'Main', path: '/vault/main' }])
    const resolveReference = mockObjectReferenceResolver({
      tasks: [recordWithDefaults('task', { id: 'task_12345678', name: 'Ship shared helpers', status: 'open', assignees: [], urgent: false, createdAt: '2026-05-11T10:00:00.000Z', updatedAt: '2026-05-11T10:00:00.000Z' })],
    })

    expect(registry.vault_main).toEqual(expect.objectContaining({ name: 'Main', path: '/vault/main' }))
    expect(resolveReference({ kind: 'task', id: 'task_12345678' })).toEqual(expect.objectContaining({
      title: 'Ship shared helpers',
      exists: true,
    }))
  })

  it('creates vi-backed vault service doubles', async () => {
    const writeCoordinator = fakeVaultWriteCoordinator()

    await expect(writeCoordinator.deleteObject('/vault', 'task', 'task_12345678')).resolves.toEqual({ path: '/vault/task/task_12345678.toml' })
    expect(writeCoordinator.deleteObject).toHaveBeenCalledWith('/vault', 'task', 'task_12345678')
  })
})
