// Writes a large synthetic vault for performance budgets (tests/perf/*.perf.test.ts):
// people, projects, tasks and notes in the demo vault's file formats, cross-linked the way
// real vaults are (task → project + assignees, note → project + people). Deterministic.
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const pad = (value) => String(value).padStart(5, '0')
const stamp = (index) => new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString()

/** Splits `objects` into 5% people, 5% projects, 60% tasks and 30% notes. */
export function largeVaultCounts(objects) {
  const people = Math.max(1, Math.round(objects * 0.05))
  const projects = Math.max(1, Math.round(objects * 0.05))
  const tasks = Math.round(objects * 0.6)
  return { people, projects, tasks, notes: objects - people - projects - tasks }
}

/** Seeds `objects` objects into an empty `vaultPath`; returns the per-kind counts. */
export function seedLargeVault(vaultPath, { objects = 10_000 } = {}) {
  if (existsSync(vaultPath) && readdirSync(vaultPath).some((name) => !name.startsWith('.'))) {
    throw new Error(`Refusing to seed ${vaultPath}: the vault is not empty.`)
  }
  const counts = largeVaultCounts(objects)
  for (const kind of ['person', 'project', 'task', 'note']) mkdirSync(join(vaultPath, kind), { recursive: true })
  const personId = (index) => `person_perf_${pad(index % counts.people)}`
  const projectId = (index) => `project_perf_${pad(index % counts.projects)}`
  for (let index = 0; index < counts.people; index += 1) {
    writeFileSync(join(vaultPath, 'person', `${personId(index)}.toml`), [
      'format = "poutine.person.v1"', `id = "${personId(index)}"`, `createdAt = ${stamp(index)}`, `updatedAt = ${stamp(index)}`,
      'pinned = false', 'archived = false', `firstName = "Person"`, `lastName = "Number ${pad(index)}"`, 'favorite = false', '',
    ].join('\n'))
  }
  for (let index = 0; index < counts.projects; index += 1) {
    writeFileSync(join(vaultPath, 'project', `${projectId(index)}.toml`), [
      'format = "poutine.project.v1"', `id = "${projectId(index)}"`, `createdAt = ${stamp(index)}`, `updatedAt = ${stamp(index)}`,
      'pinned = false', 'archived = false', `name = "Project ${pad(index)}"`, `description = "Synthetic project ${pad(index)} for performance budgets."`,
      'favorite = false', `ownerId = "${personId(index)}"`, `members = ["${personId(index)}", "${personId(index + 1)}"]`, 'system = false', '',
    ].join('\n'))
  }
  for (let index = 0; index < counts.tasks; index += 1) {
    const id = `task_perf_${pad(index)}`
    const done = index % 3 === 0
    writeFileSync(join(vaultPath, 'task', `${id}.toml`), [
      'format = "poutine.task.v1"', `id = "${id}"`, `createdAt = ${stamp(index)}`, `updatedAt = ${stamp(index)}`,
      'pinned = false', 'archived = false', `name = "Review item ${pad(index)} for project ${pad(index % counts.projects)}"`, 'sequence = 0',
      `status = "${done ? 'done' : 'open'}"`, `assignees = ["${personId(index)}"]`, `urgent = ${index % 17 === 0}`, `projectId = "${projectId(index)}"`,
      'sourceQuoteText = ""', ...(done ? [`completedAt = 2026-02-${String((index % 28) + 1).padStart(2, '0')}`] : []), 'recurrence = ""', '',
    ].join('\n'))
  }
  for (let index = 0; index < counts.notes; index += 1) {
    const id = `note_perf_${pad(index)}`
    writeFileSync(join(vaultPath, 'note', `${id}.md`), [
      '+++', 'format = "poutine.note.v1"', `id = "${id}"`, `createdAt = ${stamp(index)}`, `updatedAt = ${stamp(index)}`,
      'pinned = false', 'archived = false', 'sequence = 0', `people = ["${personId(index)}"]`, `projectId = "${projectId(index)}"`, 'sourceQuoteText = ""', '+++',
      `Meeting notes ${pad(index)}`, '', `Discussed the plan for project ${pad(index % counts.projects)} and agreed on next steps.`,
      '', `- [ ] Follow up on item ${pad(index)}`, '- [x] Share the summary', '',
    ].join('\n'))
  }
  return counts
}
