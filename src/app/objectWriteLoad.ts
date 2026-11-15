import type { ObjectKind, PersonRecord, WorkspaceObject } from '../domain/types'
import type { ObjectHydrationResult } from '../services/objectRepository'
import { errorMessageOr } from '../domain/errors.ts'

/**
 * Loading the object a write is based on (READ-3: index for reading, file for
 * writing). An edit that starts from a menu or a chat row must not take its
 * base object from a capped reference list or a read-model row: an object
 * outside that list would be skipped silently, and a row is not the whole
 * file (STORE-4). The base comes from the object's vault file through the
 * object repository; an object that was never saved comes from the loaded
 * (unsaved) workspace object instead.
 */

export type ObjectWriteLoadSource = {
  /** The vault file's object (the object repository, cached after saves). */
  getObjectResult: (kind: ObjectKind, id: string) => Promise<ObjectHydrationResult>
  isPersisted?: (id: string) => boolean
  /** The object behind an unsaved draft panel (consulted only when `isPersisted` says no file exists). */
  unsavedObject?: (kind: ObjectKind, id: string) => WorkspaceObject | undefined
  /** Loaded objects, the fallback for an unsaved draft. */
  loadedObjectsByKind?: Partial<Record<ObjectKind, readonly WorkspaceObject[]>>
}

export type ObjectWriteLoad =
  | { status: 'loaded'; object: WorkspaceObject; saved: boolean }
  | { status: 'error'; message: string }

export async function loadObjectForWrite(source: ObjectWriteLoadSource, kind: ObjectKind, id: string): Promise<ObjectWriteLoad> {
  const unsaved = source.isPersisted && !source.isPersisted(id)
    ? source.unsavedObject?.(kind, id) ?? source.loadedObjectsByKind?.[kind]?.find((object) => object.id === id)
    : undefined
  if (unsaved) return { status: 'loaded', object: unsaved, saved: false }
  try {
    const result = await source.getObjectResult(kind, id)
    if (result.status === 'loaded') return { status: 'loaded', object: result.object, saved: true }
    return { status: 'error', message: `Unable to load ${kind} ${id} for editing: ${result.error}` }
  } catch (error) {
    return { status: 'error', message: `Unable to load ${kind} ${id} for editing: ${errorMessageOr(error, 'read failed.')}` }
  }
}

/** One person file as a write decides from it (READ-3): loaded, absent, or unknown (a read
 *  error is never "absent", READ-2). */
export type PersonFileRead =
  | { status: 'loaded'; person: PersonRecord }
  | { status: 'missing' }
  | { status: 'error'; message: string }

export async function personFileRead(source: Pick<ObjectWriteLoadSource, 'getObjectResult'>, personId: string): Promise<PersonFileRead> {
  try {
    const result = await source.getObjectResult('person', personId)
    if (result.status === 'loaded') return { status: 'loaded', person: result.object as PersonRecord }
    if (result.status === 'missing') return { status: 'missing' }
    return { status: 'error', message: `Unable to read person ${personId}: ${result.error}` }
  } catch (error) {
    return { status: 'error', message: `Unable to read person ${personId}: ${errorMessageOr(error, 'read failed.')}` }
  }
}

