import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { NoteRecord, PaperRecord, RoutineRecord, TaskRecord, TranscriptRecord, WorkspaceObject } from '../domain/types'
import { loadFullVaultForReindex } from '../services/vault'
import { createTestVault } from './testVaultFactory'
import { at } from './at';

// The demo vault behind `npm run dev:temp -- --seed` and the Electron e2e specs.
const fixtureRoot = join(__dirname, '..', '..', 'tests', 'fixtures', 'demo-vault')

function fixtureFiles(): Record<string, string> {
  const files: Record<string, string> = {}
  const visit = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      if (statSync(path).isDirectory()) visit(path)
      else files[relative(fixtureRoot, path)] = readFileSync(path, 'utf8')
    }
  }
  visit(fixtureRoot)
  return files
}

async function loadDemoVault() {
  const vault = createTestVault({ files: fixtureFiles() })
  vault.installElectronApi()
  const loaded = await loadFullVaultForReindex(vault.root)
  const index = await vault.rebuildIndex()
  return { vault, loaded, index }
}

function ofKind<T extends WorkspaceObject>(objects: WorkspaceObject[], prefix: string) {
  return objects.filter((object) => object.id.startsWith(`${prefix}_`)) as T[]
}

describe('demo vault fixture', () => {
  it('parses and indexes every file with no errors', async () => {
    const { loaded, index } = await loadDemoVault()
    expect(loaded.errors).toEqual([])
    expect(index.errors).toEqual([])
  })

  it('covers people, projects, tasks, checklist notes, a transcript, grid + freeform pages and a schedule', async () => {
    const { loaded } = await loadDemoVault()
    const objects = loaded.objects
    expect(ofKind(objects, 'person').length).toBeGreaterThanOrEqual(3)
    expect(ofKind(objects, 'project').filter((project) => project.id !== 'project_inbox').length).toBeGreaterThanOrEqual(2)

    const tasks = ofKind<TaskRecord>(objects, 'task')
    expect(tasks.length).toBeGreaterThanOrEqual(4)
    expect(tasks.some((task) => task.status === 'done')).toBe(true)
    expect(tasks.some((task) => task.urgent)).toBe(true)
    expect(tasks.some((task) => task.parentTaskId)).toBe(true)

    const notes = ofKind<NoteRecord>(objects, 'note')
    expect(notes.some((note) => /^- \[ \] /mu.test(note.body) && /^- \[x\] /mu.test(note.body))).toBe(true)

    const transcripts = ofKind<TranscriptRecord>(objects, 'transcript')
    expect(transcripts.some((transcript) => transcript.transcript.length > 100 && transcript.participants.length >= 2)).toBe(true)

    const pages = ofKind<PaperRecord>(objects, 'paper')
    expect(pages.some((page) => (page.layout ?? 'grid') === 'grid' && page.rows.length > 0)).toBe(true)
    expect(pages.some((page) => page.layout === 'freeform')).toBe(true)

    const schedules = ofKind<RoutineRecord>(objects, 'routine')
    expect(schedules).toHaveLength(1)
    // A demo vault must never fire a model call on its own.
    expect(at(schedules, 0).enabled).toBe(false)
  })

  it('only references objects that exist in the vault', async () => {
    const { loaded } = await loadDemoVault()
    const ids = new Set(loaded.objects.map((object) => object.id))
    const references = loaded.objects.flatMap((object) => {
      const record = object as unknown as Record<string, unknown>
      return ['projectId', 'parentTaskId', 'transcriptId', 'taskId', 'ownerId']
        .map((key) => record[key])
        .concat(...['assignees', 'people', 'participants', 'members'].map((key) => (Array.isArray(record[key]) ? record[key] as unknown[] : [])))
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
    })
    expect(references.filter((id) => !ids.has(id))).toEqual([])
  })
})
