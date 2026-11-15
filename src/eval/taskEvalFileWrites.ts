import { contentRevision } from '../domain/contentRevision'
import { CodedError, errorCode } from '../domain/errorText/errorCore'
import { kindMergePolicy, mergeObjectFields } from '../domain/objectThreeWayMerge'
import { platformApi } from '../platform/platformApi'
import { readVaultTextIfPresent } from '../services/vaultFileRead'
import { writeVaultTextIfUnchanged } from '../services/vaultTextFileWrite'
import { taskEvalDetailedFileError } from './taskEvalFiles'

/** Why a save was refused: `path` changed outside this eval since this window last read or wrote it. */
function taskEvalFileChangedMessage(path: string) {
  return `${path} changed outside this eval, so it was not overwritten. Reload it and try again.`
}

/** The code of a save refused because its file changed outside this eval (Z7). */
const taskEvalFileChangedCode = 'eval-file-changed'

/** A refused save's error: code eval-file-changed, and the file Reload reads back. */
class TaskEvalFileChangedError extends CodedError {
  readonly path: string

  constructor(path: string) {
    super(taskEvalFileChangedCode, taskEvalFileChangedMessage(path))
    this.path = path
  }
}

/** An eval panel's file error: the text it shows, its cause's code, and a refused save's file. */
export type TaskEvalFileError = { text: string; code?: string; path?: string }

/** The panel's file error showing `text`; `cause` (the caught error) gives its code, and a refused save its file. */
export function taskEvalFileError(text: string, cause?: unknown): TaskEvalFileError {
  if (cause instanceof TaskEvalFileChangedError) return { text, code: cause.code, path: cause.path }
  const code = errorCode(cause)
  return code === undefined ? { text } : { text, code }
}

/** A refused eval file save: the file and the eval file format it holds (what Reload reads it back as). */
export type TaskEvalFileRefusal = { path: string; format: string }

/** A refused save kept for Reload: the text it was written over (null: no file) and its own text. */
type RefusedEvalSave = { format: string; base: string | null; content: string }

type FieldMap = Record<string, unknown>
const isFieldMap = (value: unknown): value is FieldMap => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Reload of a refused save: the file as changed outside (`theirs`) merged with the refused save
 * (`ours`) over the text both started from, field by field (src/domain/objectThreeWayMerge.ts),
 * so neither the panel's unsaved edit nor the outside edit is dropped. A field both changed keeps
 * the panel's value and is listed in `conflicts` (the save clock `updatedAt` is not reported).
 */
function mergeRefusedEvalSave<T>(refusedSave: RefusedEvalSave, theirs: T, parse: (text: string) => T | null): { file: T; conflicts: string[] } {
  const ours = parse(refusedSave.content)
  const base = refusedSave.base === null ? {} : parse(refusedSave.base)
  if (!isFieldMap(ours) || !isFieldMap(theirs) || !isFieldMap(base)) return { file: theirs, conflicts: [] }
  const { merged, conflicts } = mergeObjectFields(kindMergePolicy(null), base, ours, theirs)
  return { file: merged as T, conflicts: conflicts.filter((field) => field !== 'updatedAt') }
}

/**
 * Eval files (Test Gen, Eval Config, Pairs, Eval runs, model comparisons) written only over the
 * text this window last read or wrote (Z7): a run's progress save never overwrites a file another
 * window or a hand edit changed meanwhile. Every eval file write runs one at a time, in order.
 */
export function createTaskEvalFileWrites() {
  const known = new Map<string, string | null>()
  /** Paths whose last save was refused, with that save, until the file is read again. */
  const refused = new Map<string, RefusedEvalSave>()
  /** Fields the last Reload of a path kept the panel's value of over an outside change. */
  const reloadConflicts = new Map<string, string[]>()
  let queue: Promise<unknown> = Promise.resolve()
  return {
    /** The refused save a panel file error reports (the panel offers Reload for it), or null. */
    refusal(fileError: TaskEvalFileError | null): TaskEvalFileRefusal | null {
      if (fileError?.code !== taskEvalFileChangedCode || fileError.path === undefined) return null
      const refusedSave = refused.get(fileError.path)
      return refusedSave ? { path: fileError.path, format: refusedSave.format } : null
    },
    /**
     * Reads and parses the eval file at `path` (its text remembered), or throws the detailed file
     * error. After a refused save it is that save merged with the file (mergeRefusedEvalSave): the
     * panel keeps its edit and the next save goes over the file as read. A file that does not
     * parse keeps the refused save for the next Reload.
     */
    async readParsed<T>(path: string, parse: (text: string) => T | null, label: string, format: string): Promise<T> {
      const api = platformApi()
      if (!api?.readFile) throw new Error('Electron vault API is unavailable.')
      const refusedSave = refused.get(path)
      const text = await api.readFile(path)
      known.set(path, text)
      const parsed = parse(text)
      if (!parsed) throw new Error(taskEvalDetailedFileError(label, format, text))
      refused.delete(path)
      if (!refusedSave) return parsed
      const { file, conflicts } = mergeRefusedEvalSave(refusedSave, parsed, parse)
      reloadConflicts.set(path, conflicts)
      return file
    },
    /**
     * The panel's draft as it is at Reload (an edit typed after the refusal included): the next
     * read of `path` merges it instead of the refused text. Nothing without a refused save.
     */
    mergeDraftOnReload(path: string, draft: string) {
      const refusedSave = refused.get(path)
      if (refusedSave) refused.set(path, { ...refusedSave, content: draft })
    },
    /** The fields the last Reload of `path` kept the panel's value of (both sides changed them); clears them. */
    takeReloadConflicts(path: string): string[] {
      const conflicts = reloadConflicts.get(path) ?? []
      reloadConflicts.delete(path)
      return conflicts
    },
    /** Writes `content` (an eval file of `format`) over the text last seen at `path` (on disk now, the first time); refuses a changed file. */
    write(path: string, content: string, format: string): Promise<void> {
      const job = (async () => {
        await queue
        const expected = known.has(path) ? known.get(path) ?? null : await readVaultTextIfPresent(path)
        if (expected === content) return
        const result = await writeVaultTextIfUnchanged(path, content, expected === null ? null : contentRevision(expected))
        if (!result.ok) {
          refused.set(path, { format, base: expected, content })
          throw new TaskEvalFileChangedError(path)
        }
        known.set(path, content)
      })()
      // best-effort: the caller holds the rejecting eval write, and a failed write must not block the next
      queue = job.catch(() => undefined)
      return job
    },
  }
}
