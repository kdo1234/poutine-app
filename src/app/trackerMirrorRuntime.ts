import { runMirrorLink } from '../domain/trackerMirror/mirrorEngine'
import { trackerLabel } from '../domain/trackerMirror/mirrorConflicts'
import { mirrorLinkShadowedBy, mirrorTrackerAccountKey, trackerConnectionId } from '../domain/trackerMirror/mirrorLinks'
import { createMirrorPeoplePort } from '../domain/trackerMirror/mirrorPorts'
import { emptyMirrorRunCounts, mirrorRunChangedSomething, type MirrorLink, type MirrorRunSummary } from '../domain/trackerMirror/mirrorTypes'
import { loadTrackerConnector } from '../services/trackerMirror/connectorRegistry'
import {
  appendMirrorRunLog,
  createFileMirrorConflictInbox,
  createFileMirrorCreateAttemptStore,
  createFileMirrorRecordStore,
  createFileMirrorStateStore,
  createFileMirrorTeamMapStore,
  loadMirrorLinks,
  platformVaultTextFiles,
  type MirrorExternalTeamRef,
} from '../services/trackerMirror/trackerMirrorFiles'
import { relayTrackerTransport } from '../services/trackerMirror/trackerRelayTransport'
import { createTrackerMirrorService } from '../services/trackerMirror/trackerMirrorService'
import { createRoutineRunLease, type RoutineRunLease } from '../services/routineRunLease'
import { peopleDirectoryLookupDeps, requestPeopleDirectoryLookup, savePersonWith } from './peopleDirectoryLookups'
import { primeRoutineDeviceDirectory, routineLocalDeviceId } from './routineDevices'
import { logRuntimeError, poutineRuntimeLogger } from '../services/logger'
import { subscribeRoutineWake } from './routineWake'
import { announceTrackerMirrorRun, registerTrackerMirrorSyncNow } from './trackerMirrorControl'
import { createAppMirrorPerson, createAppMirrorTaskStore, createGitMirrorChangeOwner, createAppMirrorTrackerAccounts, createReadModelMirrorTeamPort, prefetchingMirrorTaskStore, readModelMirrorPersonLookup } from './trackerMirrorPorts'
import type { VaultBackgroundPorts } from './vaultBackgroundPorts'
import { errorMessage } from '../domain/errors.ts'
import { corePlatformApi, platformMethod } from '../platform/platformApi'
import { nowDate } from '../domain/dateKeys'

function failedSummary(link: MirrorLink, error: string, errorCode: string): MirrorRunSummary {
  const at = nowDate().toISOString()
  return { linkId: link.id, startedAt: at, finishedAt: at, full: true, counts: emptyMirrorRunCounts(), openConflicts: 0, itemErrors: [], error, errorCode }
}

/**
 * Starts the tracker mirror of one mounted vault (useVaultBackgroundServices): it reads and
 * writes only through `ports` (that vault's read model and write coordinator, captured at
 * start; a write after the vault left the window is refused). Returns the stop function.
 * Only links whose runner is this device poll (this device's id is its sync identity, as
 * for schedules).
 */
export function startTrackerMirrorRuntime(ports: VaultBackgroundPorts, vault: { vaultKey: () => string }): () => void {
  const vaultPath = ports.root
  const files = platformVaultTextFiles(vaultPath)
  const state = createFileMirrorStateStore(files)
  const records = createFileMirrorRecordStore(files)
  const inbox = createFileMirrorConflictInbox(files)
  const teamMap = createFileMirrorTeamMapStore(files)
  const createAttempts = createFileMirrorCreateAttemptStore(files)
  const mirrorPorts = {
    vaultPath,
    readModel: () => ports.reader,
    saveObjectMutation: ports.saveObjectMutation,
  }
  const tasks = createAppMirrorTaskStore(mirrorPorts)

  // A person the mirror creates from a tracker email is, in spirit, "an
  // email was entered": trigger H2's directory lookup the same way adding a
  // person by email does (peopleDirectoryLookups.ts), debounced/cached/
  // deduped by its coordinator and never awaited — the mirror run continues
  // whether or not (or however long) the lookup takes.
  const onPersonCreated = (personId: string, email: string) => {
    const vaultKey = vault.vaultKey()
    if (!vaultKey || !ports.isMounted()) return
    requestPeopleDirectoryLookup({ personId, email, immediate: true }, peopleDirectoryLookupDeps({
      vaultPath,
      vaultKey,
      getObject: (kind, id) => ports.readObject(kind, id),
      savePerson: savePersonWith(ports.saveManyObjectMutations),
    }))
  }

  const runLink = async (link: MirrorLink, options: { since?: string }): Promise<MirrorRunSummary> => {
    if (!ports.isMounted()) return failedSummary(link, 'The vault is no longer open in this window.', 'error')
    // The vault's other links: a second link on the same tracker project never runs (each would
    // adopt the other's tasks), and tasks of projects other links mirror are never taken over.
    let links: MirrorLink[]
    try {
      links = await loadMirrorLinks(files)
    } catch (error) {
      return failedSummary(link, errorMessage(error), 'error')
    }
    const earlier = mirrorLinkShadowedBy(links, link)
    if (earlier) {
      return failedSummary(link, `Another link of this vault already mirrors this ${trackerLabel(link.tracker)} project (${earlier.external.projectName ?? earlier.external.projectKey}); this one does not run. Unlink one of the two.`, 'invalid')
    }
    const otherLinkedProjectIds = new Set(links.filter((other) => other.id !== link.id).map((other) => other.poutineProjectId))
    const transport = relayTrackerTransport(trackerConnectionId(link))
    if (!transport) return failedSummary(link, 'Tracker access is not available on this device.', 'no-relay')
    const connector = await loadTrackerConnector(link.tracker, transport)
    if (!connector) return failedSummary(link, `This build has no ${link.tracker} connector yet.`, 'no-connector')
    // People are looked up per question (bounded read-model queries); teams are read once per run.
    const readModel = ports.reader
    const people = readModelMirrorPersonLookup(readModel)
    let trackerAccounts: Awaited<ReturnType<typeof createAppMirrorTrackerAccounts>>
    try {
      trackerAccounts = await createAppMirrorTrackerAccounts(mirrorPorts, mirrorTrackerAccountKey(link, ''))
      await people.prefetchRedirects(trackerAccounts.personIds())
    } catch (error) {
      // People the index can't answer for defer the run (READ-2): it never creates over them.
      return failedSummary(link, errorMessage(error), 'error')
    }
    let knownExternalTeams: Record<string, MirrorExternalTeamRef>
    try {
      knownExternalTeams = await teamMap.load(link.id)
    } catch (error) {
      // A team map that can't be read stops the run, so it is never saved over (READ-2).
      return failedSummary(link, errorMessage(error), 'error')
    }
    const learnedThisRun: Record<string, MirrorExternalTeamRef> = {}
    const teams = createReadModelMirrorTeamPort({
      readModel,
      knownExternalTeams: () => knownExternalTeams,
      onTeamMatched: (teamId, external) => { learnedThisRun[teamId] = external },
    })
    const summary = await runMirrorLink({
      link,
      connector,
      tasks: prefetchingMirrorTaskStore(tasks, people),
      people: createMirrorPeoplePort({
        people,
        createPerson: (person) => createAppMirrorPerson(mirrorPorts, person),
        vaultId: ports.vaultId,
        now: () => nowDate(),
        onPersonCreated,
        trackerAccounts,
      }),
      teams,
      inbox,
      records,
      createAttempts,
      otherLinkedProjectIds,
      // Each member's app pushes the changes made on it; another person's after a grace period.
      localChangeOwner: createGitMirrorChangeOwner({ vaultPath, localDeviceId: mirrorCommitDeviceId, history: corePlatformApi()?.objectGitHistory }),
      now: () => nowDate(),
      ...(options.since ? { since: options.since } : {}),
    })
    if (Object.keys(learnedThisRun).length > 0) {
      await teamMap.save(link.id, { ...knownExternalTeams, ...learnedThisRun })
    }
    return summary
  }

  // A tick that couldn't read the links or poll state ran nothing (READ-2); the next one is scheduled.
  const reportTickError = (error: unknown) => {
    poutineRuntimeLogger.warn('tracker_mirror.tick_failed', { error: errorMessage(error) })
  }
  // One window per vault on this device runs the mirror (the run lease, keyed by the vault id
  // once known): two would create every new item twice and race on the records file.
  let lease: RoutineRunLease | null = null
  let leaseVaultId: string | undefined
  const acquireRunLease = async () => {
    const vaultId = ports.vaultId || undefined
    if (!lease || vaultId !== leaseVaultId) {
      await lease?.release()
      lease = createRoutineRunLease(vaultPath, { ...(vaultId ? { vaultId } : {}), purpose: 'tracker-mirror' })
      leaseVaultId = vaultId
    }
    return lease.acquire()
  }
  // The device id commit subjects name is the sync identity. Before the directory loads it is empty, so no
  // change is another device's: treat all as own.
  const mirrorCommitDeviceId = () => routineLocalDeviceId()
  const service = createTrackerMirrorService({
    acquireRunLease,
    loadLinks: () => loadMirrorLinks(files),
    // Every member's device with a token for the site mirrors the link with that person's token.
    canRun: async (link) => link.tracker === 'mock' || Boolean((await platformMethod('trackerCredentialStatus')?.(trackerConnectionId(link)))?.saved),
    loadState: () => state.load(),
    saveState: (next) => state.save(next),
    runLink,
    onRun: (link, summary) => {
      if (summary.error || summary.itemErrors.length > 0 || mirrorRunChangedSomething(summary)) {
        void appendMirrorRunLog(files, summary).catch((error) => logRuntimeError('tracker_mirror.run_log_failed', error))
      }
      announceTrackerMirrorRun({ root: vaultPath, linkId: link.id })
    },
    onTickError: reportTickError,
  })

  let disposed = false
  // best-effort: the device directory is preloaded and the runtime still starts
  void primeRoutineDeviceDirectory().catch(() => undefined).finally(() => {
    if (!disposed) service.start()
  })
  const unsubscribeWake = subscribeRoutineWake(() => {
    service.tick().catch(reportTickError)
  })
  const unregisterSyncNow = registerTrackerMirrorSyncNow(vaultPath, service.syncNow)
  return () => {
    disposed = true
    unregisterSyncNow()
    unsubscribeWake()
    service.stop()
    void lease?.release()
  }
}
