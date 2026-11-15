import type { NativePaperRowCreateEvent } from '../platform/poutinePaperEditor'
import { trackedSave } from './pendingSaves'
import { logRuntimeError } from '../services/logger'
import type { NoteRecord, PaperRecord, TaskRecord } from '../domain/types'
import { createNote, createTask } from '../domain/markdown'
import { objectKindForId } from '../domain/objectKindConfig'
import { vaultPathForObject } from '../domain/objectSchemas'
import { paperRecordWithCreatedRow } from '../domain/paperRowCreation'
import { noteRecordWithPaperRowSourceFromInk, taskRecordWithPaperRowSourceFromInk } from '../domain/paperSourceLinks'
import { saveManySaveMutation, saveObjectMutationRequest, type ObjectMutationReport, type SaveManyRequest, throwIfMutationFailed } from './objectMutationCoordinator'
import { vaultWriteErrorEntry, type ShowAppError } from '../services/vaultFileErrorMessage'
import { nowDate } from '../domain/dateKeys'

export type NativePaperRowCreateActionsContext = {
  paperById: Map<string, PaperRecord>
  taskById: Map<string, TaskRecord>
  noteById: Map<string, NoteRecord>
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  markNativePaperRowCreated: (options: { paperId: string; rowId: string; objectId: string; fields?: Record<string, string> }) => Promise<unknown>
  markNativePaperRowCreateFailed: (options: { paperId: string; rowId: string; errorMessage?: string }) => Promise<unknown>
  showAppError: ShowAppError
}

async function persistNativePaperRowUpdates(
  ctx: NativePaperRowCreateActionsContext,
  updates: SaveManyRequest['mutations'],
) {
  const report = await ctx.saveManyObjectMutations({ source: 'orchestrator', mutations: updates })
  throwIfMutationFailed(report)
}

/** Tracked (E12): the native acknowledgement is awaited before the save is dispatched; a quit waits for both. */
export const handleNativePaperRowCreateRequested = trackedSave(handleNativePaperRowCreateRequestedUntracked)

async function handleNativePaperRowCreateRequestedUntracked(
  ctx: NativePaperRowCreateActionsContext,
  event: NativePaperRowCreateEvent,
) {
  const fields = event.fields ?? {}
  const page = ctx.paperById.get(event.paperId)
  const title = (fields.title || fields.body || fields.extracted || '').trim()
  const body = (fields.body || fields.extracted || title).trim()
  const assignee = (fields.assignee || '').trim()
  try {
    if (!page) {
      throw new Error(`Linked page not found: ${event.paperId}`)
    }
    if (event.rowType === 'task') {
      const existingTask = event.objectId ? ctx.taskById.get(event.objectId) : undefined
      const baseTask = existingTask
        ? {
            ...existingTask,
            name: title || existingTask.name,
            projectId: existingTask.projectId ?? page.projectId,
            dueDate: fields.dueDate || undefined,
            urgent: fields.urgent === 'true',
            assignees: objectKindForId(assignee) === 'person' ? [assignee] : [],
            updatedAt: nowDate().toISOString(),
          }
        : createTask(title || 'Page task', {
            projectId: page.projectId,
            dueDate: fields.dueDate || undefined,
            urgent: fields.urgent === 'true',
            assignees: objectKindForId(assignee) === 'person' ? [assignee] : [],
          })
      const updatedPage = paperRecordWithCreatedRow(page, event, baseTask.id)
      const linkedRow = updatedPage.rows.find((row) => row.rowId === event.rowId)
      const task = linkedRow ? taskRecordWithPaperRowSourceFromInk(baseTask, updatedPage, linkedRow) : baseTask
      const taskRecord = { ...task, sequence: task.sequence ?? 0 }
      const updates: SaveManyRequest['mutations'] = [
        saveObjectMutationRequest({ kind: 'task', previous: existingTask, object: taskRecord }),
        saveManySaveMutation('paper', updatedPage, page),
      ]
      await ctx.markNativePaperRowCreated({ paperId: event.paperId, rowId: event.rowId, objectId: task.id, fields })
      await persistNativePaperRowUpdates(ctx, updates)
      return
    }

    const existingNote = event.objectId ? ctx.noteById.get(event.objectId) : undefined
    const baseNote = existingNote
      ? {
          ...existingNote,
          body: body || title || existingNote.body,
          projectId: existingNote.projectId ?? page.projectId,
          people: existingNote.people?.length ? existingNote.people : page.participants ?? [],
          updatedAt: nowDate().toISOString(),
        }
      : createNote(title || 'Page note', body || title || 'Page note')
    const updatedPage = paperRecordWithCreatedRow(page, event, baseNote.id)
    const linkedRow = updatedPage.rows.find((row) => row.rowId === event.rowId)
    const note = linkedRow ? noteRecordWithPaperRowSourceFromInk(baseNote, updatedPage, linkedRow) : baseNote
    const record = {
      ...note,
      projectId: note.projectId ?? page.projectId,
      people: note.people?.length ? note.people : page.participants ?? [],
      sequence: note.sequence ?? 0,
    }
    const updates: SaveManyRequest['mutations'] = [
      saveObjectMutationRequest({ kind: 'note', previous: existingNote, object: record }),
      saveManySaveMutation('paper', updatedPage, page),
    ]
    await ctx.markNativePaperRowCreated({ paperId: event.paperId, rowId: event.rowId, objectId: record.id, fields })
    await persistNativePaperRowUpdates(ctx, updates)
  } catch (error) {
    const message = error instanceof Error ? error.message : `Unable to create ${event.rowType} from page row.`
    await ctx.markNativePaperRowCreateFailed({ paperId: event.paperId, rowId: event.rowId, errorMessage: message }).catch((markError) => logRuntimeError('native_paper.mark_failed', markError))
    ctx.showAppError(vaultWriteErrorEntry(vaultPathForObject('paper', event.paperId), error, 'page-row-create-failed', event.rowType), { supersedes: 'create-row' })
  }
}
