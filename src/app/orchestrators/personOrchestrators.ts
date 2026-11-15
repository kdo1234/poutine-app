import type { PendingTargetStore } from '../pendingReferenceTargets'
import { personMergeNeedsIndexMessage } from '../../services/readModel/readFailures'
import type { CreateOptions } from '../kindHooks/kindCreators'
import type { RunDeleteSet } from '../deleteOperationRunner'
import type { PersonRecord, ObjectKind, NoteRecord, WorkspaceObject, SelectedObjectIds } from '../../domain/types'
import type { WorkspaceOpenMode } from '../types'
import type { PendingSingleReferenceTarget, PeopleFieldTarget } from '../../components/panelComposition'
import { personNameFromParts } from '../appHelpers'
import { isPoutineId } from '../../domain/ids'
import { createRandomPersonId } from '../../domain/personIds'
import { preloadEmailBornPersonIds } from '../emailBornPersonIds'
import { normalizeEmail, normalizeEmailList } from '../../domain/personEmail'
import { vaultPathForObject } from '../../domain/objectSchemas'
import { createNote } from '../../domain/markdown'
import { debugPeoplePickerFlow, peoplePickerTargetSummary } from '../peoplePickerFlowDebug'
import { draftSaveLostToLocalDelete } from '../../services/localObjectMergeHints'
import { plainErrorCause } from '../../domain/errorText/errorCore'
import { saveManySaveMutation, saveObjectMutationRequest, type ObjectMutationReport, type SaveManyRequest, mutationFailure } from '../objectMutationCoordinator'
import { deleteMergedAway, saveUpdatedReferencingObjectMutations } from './mergeMutationHelpers'
import type { RenameObjectWorkspaceContext } from './renameContext'
import type { DraftFieldRead } from '../../domain/kindDraftFields'
import { personSaveHooks, type PersonSaveHookContext } from '../kindHooks/person.save'
import { assembleKindSaveSpec } from './kindSaveSpec'
import { saveKindPanel } from './kindSave'
import { personRecordWithDefaults } from '../personPanelModel'
import { unusedObjectIdIn, type ObjectIdTaken, type UnusedObjectId } from '../objectIdReadModel'
import type { PersonFileRead } from '../objectWriteLoad'
import { openProvisionalPersonDraft } from '../provisionalPersonDraft'
import { errorMessageOr } from '../../domain/errors.ts'
import { vaultWriteFailureEntry, type ShowAppError, appErrorCodeEntry, appErrorDetailEntry } from '../../services/vaultFileErrorMessage'
import { trackPendingSave } from '../pendingSaves'
import { logRuntimeError } from '../../services/logger'
import { nowDate } from '../../domain/dateKeys'

/** A save refused because the email holder lookup could not answer (READ-2): a save error, not list copy (SE8). */
const personEmailCheckFailedMessage = "Couldn't save this person. Poutine couldn't check whether someone already has this email address; try again."

/** A merge that failed puts the current user back; when that fails too, the error says so (Z6). */
async function currentUserRollbackNote(rollback: () => Promise<unknown>): Promise<string> {
  try {
    await rollback()
    return ''
  } catch (error) {
    return ` The current user could not be set back: ${plainErrorCause(error)}`
  }
}

export interface PersonOrchestratorContext {
  workspaceReady: boolean
  /** The window's mounted vault — panels opened here are scoped to it (Phase 8 D2). */
  sessionVaultId: string
  vaultPath: string
  /** Loaded people: only a person a panel or command names by id is looked up here. */
  personRecords: PersonRecord[]
  /** Every object referencing these people, read fresh (read model object_refs); null when unavailable. */
  loadPersonReferrers: (personIds: readonly string[]) => Promise<WorkspaceObject[] | null>
  /** Fresh read of a person that is not loaded (merge). */
  loadObject: (kind: ObjectKind, id: string) => Promise<WorkspaceObject | null>
  vaultSettings: { currentUserId?: string }
  selectedObjectIds: SelectedObjectIds
  patchDrafts: (key: string, fields: Record<string, unknown>) => void
  clearDraft: (key: string) => void
  setObjectSaveErrors: (updater: (current: Record<string, string>) => Record<string, string>) => void
  clearSelectedObjectId: (kind: ObjectKind) => void
  setSelectedObjectId: (kind: ObjectKind, id: string) => void
  openObjectPanel: (panel: { id: string; vaultId: string; type: 'person'; personId: string }, mode?: WorkspaceOpenMode) => void
  openPersonPanel: (personId: string) => void
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  /** The merged-away people go as one delete operation. */
  runDeleteSet: RunDeleteSet
  showAppError: ShowAppError
  confirmMergePerson: (records: readonly { id: string }[], countsFor: (survivorId: string) => { refsCount: number; currentUserWillChange: boolean }, defaultSurvivorId: string) => Promise<string | null>
  persistMergedVaultSettings: (updates: { currentUserId: string }) => Promise<void>
  renamePerson: (request: PersonPanelSaveRequest) => string | false | Promise<string | false>
  /** The person panel's First/Last drafts (undefined: not drafted, the record's own stands). */
  personDraftNameFields: (personId: string) => PersonDraftNameFields
}

/** The First/Last name drafts of a person panel; a field left undefined keeps the saved record's. */
export interface PersonDraftNameFields {
  firstName?: string
  lastName?: string
}

/** What a person panel save carries: its id and its own name fields, never a display label (KIND-3). */
export interface PersonPanelSaveRequest extends PersonDraftNameFields {
  /** The panel's person id: an existing person's, or the provisional id of a new-person panel. */
  personId?: string
}

/** The manual person merge: asks first, then writes the merge with a provenance note. The only way people are merged (FR69). */
export type PersonMergePeople = (personIds: string[]) => Promise<void>

export function makePersonOrchestrators(ctx: PersonOrchestratorContext) {
  /** Opens a New person panel under its own provisional id (APP-2). */
  function personCreateFromButton(options: CreateOptions<'person'> = {}) {
    if (!ctx.workspaceReady) return
    openProvisionalPersonDraft(ctx, options.mode, options.display?.trim() ?? '')
  }


  /** Saves the person panel for `personId` (its drafts are keyed by id). */
  async function personSave(personId: string) {
    return ctx.renamePerson({ personId: personId || undefined, ...ctx.personDraftNameFields(personId) })
  }

  async function personMergePeople(personIds: string[]): Promise<void> {
    if (!ctx.workspaceReady || personIds.length < 2) return
    // The people are read fresh, so one that is not loaded still merges.
    const records = (await Promise.all(personIds.map((id) => ctx.loadObject('person', id))))
      .filter((r): r is PersonRecord => Boolean(r))
    if (records.length < 2 || !records[0]) return

    const now = nowDate().toISOString()
    // Merging is not needed at first paint: its code loads on first use.
    const { buildProvenanceNoteBody, mergePeople } = await import('../../domain/mergePeople')
    // Referencing objects come from the read model over the whole vault, not the loaded records.
    const referrers = await ctx.loadPersonReferrers(records.map((record) => record.id))
    if (!referrers) {
      ctx.showAppError(appErrorDetailEntry(vaultPathForObject('person', records[0].id), personMergeNeedsIndexMessage))
      return
    }
    const preview = mergePeople({ people: records, allObjects: referrers, vaultSettings: ctx.vaultSettings, now })
    // The confirm's counts are each survivor's own preview, so a different pick is not told the default's counts.
    const previews = new Map(records.map((record) => [record.id, record.id === preview.survivor.id ? preview : mergePeople({ people: records, allObjects: referrers, vaultSettings: ctx.vaultSettings, now, chosenId: record.id })]))
    const chosenId = await ctx.confirmMergePerson(
      records,
      (id) => ({ refsCount: previews.get(id)?.updatedReferencingObjects.length ?? 0, currentUserWillChange: Boolean(previews.get(id)?.updatedVaultSettings) }),
      preview.survivor.id,
    )
    if (typeof chosenId !== 'string') return
    // The merge writes after the user answered: quit, a vault switch and a sync wait until the saves, the reference updates and the delete of the merged-away objects all settled.
    await trackPendingSave((async () => {
      const result = previews.get(chosenId) ?? mergePeople({ people: records, allObjects: referrers, vaultSettings: ctx.vaultSettings, now, chosenId })

      const provenanceBody = buildProvenanceNoteBody(result.provenance)
      const provenanceNoteRecord: NoteRecord = { ...createNote('Person merge provenance', provenanceBody), people: [result.survivor.id] }

      const objectById = new Map<string, WorkspaceObject>([...records, ...referrers].map((object) => [object.id, object]))
      let settingsPersisted = false
      const existingSurvivor = records.find((r) => r.id === result.survivor.id)
      if (!existingSurvivor) {
        ctx.showAppError(appErrorCodeEntry('person-merge-survivor-missing', vaultPathForObject('person', result.survivor.id)))
        return
      }
      const mutations: SaveManyRequest['mutations'] = saveUpdatedReferencingObjectMutations(result.updatedReferencingObjects, objectById)
      mutations.push(saveManySaveMutation('person', result.survivor, existingSurvivor, vaultPathForObject('person', result.survivor.id)))
      mutations.push(saveObjectMutationRequest({
        kind: 'note',
        object: provenanceNoteRecord,
        errorPath: vaultPathForObject('note', provenanceNoteRecord.id),
      }))
      try {
        if (result.updatedVaultSettings) {
          await ctx.persistMergedVaultSettings(result.updatedVaultSettings)
          settingsPersisted = true
        }
        const report = await ctx.saveManyObjectMutations({ source: 'orchestrator', mutations })
        const failed = mutationFailure(report)
        if (failed) {
          const rollbackNote = settingsPersisted && ctx.vaultSettings.currentUserId ? await currentUserRollbackNote(() => ctx.persistMergedVaultSettings({ currentUserId: ctx.vaultSettings.currentUserId ?? '' })) : ''
          ctx.showAppError(appErrorDetailEntry(failed.path ?? vaultPathForObject('person', result.survivor.id), `${failed.message}${rollbackNote}`))
          return
        }
        if (!(await deleteMergedAway(ctx.runDeleteSet, 'Merged people', 'person', result.deletedPersonIds, objectById))) return
      } catch (error) {
        const rollbackNote = settingsPersisted && ctx.vaultSettings.currentUserId ? await currentUserRollbackNote(() => ctx.persistMergedVaultSettings({ currentUserId: ctx.vaultSettings.currentUserId ?? '' })) : ''
        ctx.showAppError(appErrorDetailEntry(vaultPathForObject('person', result.survivor.id), `${errorMessageOr(error, 'Unable to merge people.')}${rollbackNote}`))
        return
      }
      ctx.setSelectedObjectId('person', result.survivor.id)
      ctx.openPersonPanel(result.survivor.id)
    })())
  }

  return { personCreateFromButton, personSave, personMergePeople }
}

export interface RenamePersonContext extends RenameObjectWorkspaceContext {
  personRecords: PersonRecord[]
  /** The synced vault id (settings.yaml) — salts email-born person ids. */
  vaultId?: string
  /** A fresh read of a person the loaded records do not hold (READ-3: decide the save from the file). */
  loadPerson?: (personId: string) => Promise<PersonFileRead>
  /** The person already holding a normalized email anywhere in the vault, '' when none, null
   *  when the read model can't answer (read model, fetched through the client; write-time
   *  "attach, don't duplicate"; unknown refuses the create, READ-2). */
  emailHolderId?: (email: string) => Promise<string | null>
  /** Loaded objects' ids (skipped as a new id is drawn). */
  objectIdTaken?: ObjectIdTaken
  /** A new person id unused in the whole vault (checked through the client when it is created). */
  unusedObjectId?: UnusedObjectId
  /** An email was entered for a person (added or linked by email): the only
   *  trigger for a People directory lookup besides the person's email field. */
  onPersonEmailEntered?: (personId: string, email: string) => void
  draftField: <T>(objectKey: string, field: string, fallback: T) => T
  clearDraft: (key: string) => void
  pendingPeopleArrayPersonTargets: PendingTargetStore<PeopleFieldTarget>
  addPeopleToField: (target: PeopleFieldTarget, personId: string) => void
  /** Targets waiting on a created object's draft panel, keyed by panel id (APP-2). */
  pendingSingleReferenceTargets: PendingTargetStore<PendingSingleReferenceTarget>
  patchDraft: (key: string, field: string, value: unknown) => void
}

/** A person panel's id from its object id (a blank new-person panel has none). */
function personPanelIdFor(personId: string) {
  return `person:${personId}`
}

/** The panel's route: the panel's own First/Last drafts through the hand save (minted id, panel re-key). */
export function makePersonPanelRoute(ctx: PersonSaveHookContext & { records: readonly PersonRecord[]; draftField: DraftFieldRead }) {
  const spec = assembleKindSaveSpec('person', personSaveHooks, ctx, ctx)
  return (personId: string, panel: unknown, draftField: DraftFieldRead) => saveKindPanel(spec, personId, panel, { loadedRecord: () => undefined, save: () => undefined, draftField })
}

export function makeRenamePerson(ctx: RenamePersonContext) {
  /** Adds the person to the people field whose "Add person" opened the
   *  saved draft panel (`panelId`), and only that one. */
  function populatePendingPeopleArray(personId: string, panelId: string) {
    const target = ctx.pendingPeopleArrayPersonTargets.take([panelId])
    debugPeoplePickerFlow('renamePerson:populatePendingPeopleArray:start', {
      personId,
      panelId,
      chosenTarget: peoplePickerTargetSummary(target),
    })
    if (!target) {
      debugPeoplePickerFlow('renamePerson:populatePendingPeopleArray:noTarget', { personId })
      return
    }
    ctx.addPeopleToField(target, personId)
    debugPeoplePickerFlow('renamePerson:populatePendingPeopleArray:done', {
      personId,
      target: peoplePickerTargetSummary(target),
    })
  }
  function populatePendingSingleReference(personId: string, panelId: string) {
    const target = ctx.pendingSingleReferenceTargets.take([panelId])
    if (!target || target.refKind !== 'person') return
    ctx.patchDraft(target.recordId, target.draftFieldName, personId)
  }

  /**
   * Saves the person panel for `request.personId`: an existing person's id (so a same-name
   * person is never the one edited) or the provisional id a new-person panel was opened with.
   * The name is the panel's own First/Last fields (drafts, else the saved record's): never a
   * display label or a re-split of one (KIND-3), so "Mary Ann" + "Kim" and directory-managed
   * names survive any save. A person the loaded records do not hold yet is read from its file
   * (READ-3), so a panel opened before the index caught up still saves.
   * A new person gets that provisional id or an opaque random one — never an id derived
   * from the name (people-email-keyed.md §2.3). Resolves to the saved panel id once the
   * save is dispatched, false when it is refused.
   */
  return async function renamePerson(request: PersonPanelSaveRequest): Promise<string | false> {
    const personId = request.personId || undefined
    // Drafts and editor state are keyed by the panel's person id, never by name.
    const oldKey = (personId ?? '')
    if (!ctx.workspaceReady) {
      debugPeoplePickerFlow('renamePerson:blocked:notWorkspaceReady', { provisionalId: personId })
      return false
    }
    // The favorite draft as it is now: a closing panel discards its drafts while the read model answers.
    const favoriteDraft = ctx.draftField<unknown>(oldKey, 'favorite', undefined)
    const favoriteFor = (person: PersonRecord | undefined) => (favoriteDraft === undefined ? person?.favorite ?? false : favoriteDraft) === true
    let existing = personId ? ctx.personRecords.find((person) => person.id === personId) : undefined
    if (!existing && personId && isPoutineId(personId, 'person') && ctx.loadPerson) {
      // A file that is absent or can't be read is created create-only below: an existing
      // file at that id refuses the write instead of being replaced (READ-2).
      const read = await ctx.loadPerson(personId)
      if (read.status === 'loaded') existing = read.person
    }
    if (existing) return saveExistingPerson(existing, request, oldKey, favoriteFor(existing))
    return createPerson(request, oldKey, personId, favoriteFor(undefined))
  }

  function saveExistingPerson(existing: PersonRecord, request: PersonPanelSaveRequest, oldKey: string, favorite: boolean): string | false {
    if (draftSaveLostToLocalDelete(existing.id, ctx.vaultId)) return false
    const firstName = request.firstName !== undefined ? request.firstName.trim() : existing.firstName
    const lastName = request.lastName !== undefined ? request.lastName.trim() : existing.lastName
    if (!personNameFromParts(firstName, lastName)) {
      ctx.setObjectSaveErrors((current) => ({ ...current, [oldKey]: 'Enter a person name with at least one letter or number.' }))
      return false
    }
    const panelId = `person:${existing.id}`
    const nameChanged = firstName !== existing.firstName || lastName !== existing.lastName
    if (!nameChanged && favorite === (existing.favorite ?? false)) return panelId
    ctx.clearObjectEditorState(oldKey, oldKey)
    if (nameChanged) ctx.clearDraft(oldKey)
    // Spread the record first so v2 fields (emails, mergedIds, [external], …) survive.
    const updated: PersonRecord = { ...existing, firstName, lastName, favorite, updatedAt: nowDate().toISOString() }
    debugPeoplePickerFlow('renamePerson:existing:persistScheduled', { personId: existing.id, nameChanged })
    void persistPersonRenameBatch(ctx, updated, existing, {
      onPersisted: () => {
        populatePendingPeopleArray(existing.id, personPanelIdFor(oldKey))
        populatePendingSingleReference(existing.id, personPanelIdFor(oldKey))
      },
    })
    return panelId
  }

  /**
   * A person added by an email that `personId` already holds (or whose email-born file
   * exists): the draft attaches to that person, the field that opened it gets that id, and a
   * person read from its file that lacks the address gets it added (never a second person).
   */
  function attachToEmailPerson(personId: string, email: string, oldKey: string, person?: PersonRecord): string {
    ctx.clearDraft(oldKey)
    populatePendingPeopleArray(personId, personPanelIdFor(oldKey))
    populatePendingSingleReference(personId, personPanelIdFor(oldKey))
    if (person && !normalizeEmailList(person.emails ?? []).includes(email)) {
      const emails = normalizeEmailList([...(person.emails ?? []), email])
      void persistPersonRenameBatch(ctx, { ...person, emails, primaryEmail: person.primaryEmail && emails.includes(person.primaryEmail) ? person.primaryEmail : emails[0], updatedAt: nowDate().toISOString() }, person)
    }
    ctx.onPersonEmailEntered?.(personId, email)
    return `person:${personId}`
  }

  async function createPerson(request: PersonPanelSaveRequest, oldKey: string, provisionalId: string | undefined, favorite: boolean): Promise<string | false> {
    const typedFirst = (request.firstName ?? '').trim()
    const typedLast = (request.lastName ?? '').trim()
    const typed = personNameFromParts(typedFirst, typedLast)
    // A new person typed as an email is keyed by it: attach to whoever already
    // holds the address, otherwise mint the deterministic email-born id so the
    // same address created on another device lands on the same file.
    const email = normalizeEmail(typed)
    let emailBornId = ''
    if (email) {
      const holderId = ctx.emailHolderId ? await ctx.emailHolderId(email) : ''
      // Unknown is never "nobody" (READ-2): a create now could duplicate the holder.
      if (holderId === null) {
        ctx.setObjectSaveErrors((current) => ({ ...current, [oldKey]: personEmailCheckFailedMessage }))
        return false
      }
      if (holderId) return attachToEmailPerson(holderId, email, oldKey)
      emailBornId = await emailBornPersonIdFor(email, ctx.vaultId ?? '')
      // The email-born file may exist before the index lists it (another window or device
      // added the address): that file is the person (READ-3), updated, never re-created.
      const existing = emailBornId ? await ctx.loadPerson?.(emailBornId) : undefined
      if (existing?.status === 'loaded') return attachToEmailPerson(emailBornId, email, oldKey, existing.person)
    }
    const name = email ? { firstName: email.slice(0, email.indexOf('@')), lastName: '' } : { firstName: typedFirst, lastName: typedLast }
    const emailFields: Partial<PersonRecord> = email ? { emails: [email], primaryEmail: email } : {}
    const objectId = !typed ? '' : emailBornId
      || (provisionalId && isPoutineId(provisionalId, 'person') ? provisionalId : '')
      || await (ctx.unusedObjectId ?? unusedObjectIdIn(null))('person', () => createRandomPersonId((id) => ctx.objectIdTaken?.('person', id) ?? false))
    debugPeoplePickerFlow('renamePerson:start', {
      provisionalId,
      objectId,
      pendingTarget: peoplePickerTargetSummary(ctx.pendingPeopleArrayPersonTargets.get(personPanelIdFor(oldKey))),
    })
    if (draftSaveLostToLocalDelete(objectId, ctx.vaultId)) return false
    if (!objectId) {
      debugPeoplePickerFlow('renamePerson:blocked:noId', { provisionalId })
      ctx.setObjectSaveErrors((current) => ({ ...current, [oldKey]: 'Enter a person name with at least one letter or number.' }))
      return false
    }
    // Once saved, the panel (and its drafts) live under the person's id.
    const newKey = objectId
    ctx.clearObjectEditorState(oldKey, newKey)
    ctx.clearDraft(oldKey)
    const now = nowDate().toISOString()
    const personObject: PersonRecord = { ...emailFields, ...personRecordWithDefaults(objectId, name.firstName, name.lastName, {
      favorite,
      createdAt: now,
      updatedAt: now,
    }) }
    const newPanelId = `person:${personObject.id}`
    const oldPanelIds = new Set([personPanelIdFor(oldKey), personPanelIdFor(newKey), 'person:new', provisionalId ? `person:${provisionalId}` : ''])
    ctx.setSelectedObjectId('person', personObject.id)
    ctx.setActiveWorkspaceTabId((current) => oldPanelIds.has(current) ? newPanelId : current)
    ctx.setActiveRightWorkspaceTabIds((current) => current.map((id) => oldPanelIds.has(id) ? newPanelId : id))
    ctx.setFocusedWorkspacePanelId((current) => oldPanelIds.has(current) ? newPanelId : current)
    ctx.setRightWorkspaceTabGroups((current) => current.map((group) => group.map((id) => oldPanelIds.has(id) ? newPanelId : id)))
    ctx.setWorkspacePanels((current) => current.map((panel) =>
      panel.type === 'person' && (oldPanelIds.has(panel.id) || panel.personId === personObject.id)
        ? { id: newPanelId, vaultId: panel.vaultId, type: 'person' as const, personId: personObject.id }
        : panel,
    ))
    debugPeoplePickerFlow('renamePerson:persistScheduled', {
      newPanelId,
      personId: personObject.id,
      pendingTarget: peoplePickerTargetSummary(ctx.pendingPeopleArrayPersonTargets.get(personPanelIdFor(oldKey))),
    })
    void persistPersonRenameBatch(ctx, personObject, undefined, {
      // Two windows adding one address mint the same email-born id: the create that loses
      // (create-only) attaches to the file the other wrote instead of failing.
      recover: email ? async () => {
        const winner = await ctx.loadPerson?.(personObject.id)
        if (winner?.status !== 'loaded') return false
        attachToEmailPerson(personObject.id, email, oldKey, winner.person)
        return true
      } : undefined,
      onPersisted: () => {
        debugPeoplePickerFlow('renamePerson:onPersisted', {
          newPanelId,
          personId: personObject.id,
          pendingTarget: peoplePickerTargetSummary(ctx.pendingPeopleArrayPersonTargets.get(personPanelIdFor(oldKey))),
        })
        populatePendingPeopleArray(personObject.id, personPanelIdFor(oldKey))
        populatePendingSingleReference(personObject.id, personPanelIdFor(oldKey))
        if (email) ctx.onPersonEmailEntered?.(personObject.id, email)
      },
      onFailed: () => {
        debugPeoplePickerFlow('renamePerson:onFailed', { newPanelId, personId: personObject.id })
        ctx.setSelectedObjectId('person', '')
        ctx.setActiveWorkspaceTabId((current) => current === newPanelId ? personPanelIdFor(oldKey) : current)
        ctx.setActiveRightWorkspaceTabIds((current) => current.map((id) => id === newPanelId ? personPanelIdFor(oldKey) : id))
        ctx.setFocusedWorkspacePanelId((current) => current === newPanelId ? personPanelIdFor(oldKey) : current)
        ctx.setRightWorkspaceTabGroups((current) => current.map((group) => group.map((id) => id === newPanelId ? personPanelIdFor(oldKey) : id)))
        ctx.setWorkspacePanels((current) => current.map((panel) =>
          panel.type === 'person' && panel.id === newPanelId
            ? { ...panel, id: personPanelIdFor(oldKey), personId: provisionalId ?? '' }
            : panel,
        ))
      },
    })
    return newPanelId
  }
}

/** A person panel save no caller awaits: quit, a vault switch and a sync wait for it (pendingSaves.ts). */
function persistPersonRenameBatch(...args: Parameters<typeof persistPersonRename>) {
  return trackPendingSave(persistPersonRename(...args))
}

async function persistPersonRename(
  ctx: RenamePersonContext,
  personObject: PersonRecord,
  existing: PersonRecord | undefined,
  callbacks: { onPersisted?: () => void; onFailed?: () => void; recover?: () => Promise<boolean> } = {},
) {
  debugPeoplePickerFlow('persistPersonRenameBatch:start', {
    personId: personObject.id,
    existingId: existing?.id ?? null,
  })
  const report = await ctx.saveManyObjectMutations({
    source: 'orchestrator',
    mutations: [
      saveObjectMutationRequest({
        kind: 'person' as const,
        object: personObject,
        ...(existing ? { previous: existing } : {}),
        // A new person (or a new id) must never overwrite an existing file.
        ...(!existing || existing.id !== personObject.id ? { createOnly: true } : {}),
        errorPath: vaultPathForObject('person', personObject.id),
      }),
    ],
  })
  const failed = mutationFailure(report)
  if (failed) {
    debugPeoplePickerFlow('persistPersonRenameBatch:error', {
      personId: personObject.id,
      existingId: existing?.id ?? null,
      message: failed.message,
    })
    if (callbacks.recover && await callbacks.recover()) return
    callbacks.onFailed?.()
    ctx.showAppError(vaultWriteFailureEntry(failed.path ?? vaultPathForObject('person', personObject.id), failed))
    return
  }
  debugPeoplePickerFlow('persistPersonRenameBatch:success', {
    personId: personObject.id,
    existingId: existing?.id ?? null,
  })
  callbacks.onPersisted?.()
}

/** The deterministic email-born id of `email` (its code loads on first use); '' only when it
 *  can't load, and the person then gets a random id (the auto-merge still converges them). */
async function emailBornPersonIdFor(email: string, vaultId: string): Promise<string> {
  try {
    return (await preloadEmailBornPersonIds()).emailBornPersonId(email, vaultId)
  } catch (error) {
    logRuntimeError('vault.email_born_id_failed', error)
    return ''
  }
}
