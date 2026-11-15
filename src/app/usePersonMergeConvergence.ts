import { useInsertionEffect, useEffect, useRef, useState } from 'react'
import type { ObjectRepository } from '../services/objectRepository'
import { plainErrorCause } from '../domain/errorText/errorCore'
import { recordRuntimeDiagnostic } from '../services/runtimeDiagnostics'
import type { StaleMergedPersonId } from '../services/readModel/personIndex'
import type { ReadModelReader } from '../services/readModel/client/types'
import { useReadModel } from './readModel/useReadModel'
import type { ObjectMutationReport, SaveManyRequest } from './objectMutationCoordinator'
import { currentUserAfterPersonMerges } from './personCurrentUserRedirect'
import { preloadEmailBornPersonIds } from './emailBornPersonIds'
import { errorMessage } from '../domain/errors.ts'

export type UsePersonMergeConvergenceDeps = {
  workspaceReady: boolean
  /** The window's mounted vault; everything here is scoped to it. */
  vaultPath: string
  /** The mounted vault's read model (null while no vault is open). */
  readModel: ReadModelReader | null
  objectRepository: ObjectRepository
  saveManyObjectMutations: (request: SaveManyRequest) => Promise<ObjectMutationReport>
  currentUserId: string
  persistCurrentUserId: (personId: string) => Promise<void>
  personExists: (personId: string) => boolean | Promise<boolean>
}

/**
 * Never merges people (FR69): two people sharing an address stay two people
 * until the user accepts the "Possible duplicate" suggestion, which runs the
 * manual merge. This hook only completes merges already made (here or on
 * another device): once per mounted vault, and on every later change of its
 * read model (sync, conflict resolution, external reindex, local saves) that
 * leaves an object naming a merged-away id, the convergence pass runs
 * (src/app/personMergeConvergence.ts). It also moves this device's current
 * user to its survivor when another device merged it away. One run at a time
 * per vault; a run that failed is not retried until the stale ids change.
 */
export function usePersonMergeConvergence(deps: UsePersonMergeConvergenceDeps) {
  const latest = useRef(deps)
  useInsertionEffect(() => { latest.current = deps })
  const state = useRef<{ running: boolean; rerun: boolean; failedSignature: string; vaultPath: string; opened: boolean }>({ running: false, rerun: false, failedSignature: '', vaultPath: '', opened: false })
  const { workspaceReady, vaultPath, readModel } = deps
  const { client } = useReadModel()
  // Bumped by every change event for this vault: the checks below re-run on the changed index.
  const [indexGeneration, setIndexGeneration] = useState(0)

  useEffect(() => {
    if (!readModel) return undefined
    const scope = readModel.scope
    return client.subscribe((event) => {
      if (event.vaultId === scope) setIndexGeneration((generation) => generation + 1)
    })
  }, [client, readModel])

  useEffect(() => {
    if (!workspaceReady || !readModel || !vaultPath) return
    if (state.current.vaultPath !== vaultPath) state.current = { running: false, rerun: false, failedSignature: '', vaultPath, opened: false }
    // Email-born ids are only needed once someone creates a person from an email.
    // best-effort: email-born ids are preloaded and a miss retries on the next create
    void preloadEmailBornPersonIds().catch(() => undefined)
    // Guarded like the duplicate check below: an unavailable read model (a replaced or
    // closed index) rejects, and that must never surface as an unhandled rejection.
    void (async () => {
      let redirect = ''
      try {
        redirect = await currentUserAfterPersonMerges(latest.current.currentUserId, readModel, latest.current.personExists)
      } catch (error) {
        recordRuntimeDiagnostic({ category: 'vault', event: 'current_user_redirect_check_failed', details: { message: errorMessage(error) } })
      }
      if (redirect) await latest.current.persistCurrentUserId(redirect).catch((error: unknown) => recordRuntimeDiagnostic({ category: 'vault', event: 'current_user_redirect_save_failed', details: { message: plainErrorCause(error) } }))
    })()

    // A run that is still going when the index changes again re-checks the
    // newest index once it finishes.
    const run = async (reader: ReadModelReader) => {
      const current = state.current
      if (current.running) {
        current.rerun = true
        return
      }
      let stale: StaleMergedPersonId[]
      try {
        stale = await reader.query('staleMergedPersonIds', { limit: 1 })
      } catch (error) {
        // An unavailable (replaced, closed) index; its successor's change event runs its own check.
        recordRuntimeDiagnostic({ category: 'vault', event: 'people_merge_convergence_check_failed', details: { message: errorMessage(error) } })
        return
      }
      const signature = JSON.stringify(stale)
      // Members follow merges once per open; references whenever one still names a merged-away id.
      if ((stale.length === 0 && current.opened) || signature === current.failedSignature) return
      current.opened = true
      current.running = true
      const d = latest.current
      try {
        const { runPersonMergeConvergenceForVault } = await import('./personMergeConvergence')
        await runPersonMergeConvergenceForVault(vaultPath, reader, d)
      } catch (error) {
        current.failedSignature = signature
        recordRuntimeDiagnostic({ category: 'vault', event: 'people_merge_convergence_failed', details: { message: errorMessage(error) } })
      } finally {
        current.running = false
        const next = latest.current.readModel
        if (current.rerun && state.current === current && next) {
          current.rerun = false
          void run(next)
        }
      }
    }
    void run(readModel)
  }, [indexGeneration, readModel, vaultPath, workspaceReady])
}
