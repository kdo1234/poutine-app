/**
 * R21: the renderer's one consent store (the kinds, keys and words are src/domain/consents.ts).
 * It reads the device-local app settings, keeps one snapshot every screen shares, and writes
 * through the settings-patch owner, so a toggle in Settings takes effect at once for the tool
 * wiring, the embedding gate and the people directory client alike.
 */
import { createChangeSignal } from '../domain/externalStore'
import {
  browserHistoryConsented,
  consentSettingKeys,
  consentWords,
  peopleDirectoryConsentMap,
  remoteEmbeddingConsentHost,
} from '../domain/consents'
import { confirmDestructiveAction } from '../platform/confirmDestructive'
import { corePlatformApi } from '../platform/platformApi'
import { queueAppSettingsPatch, writeAppSettingsEntry } from './appSettingsPatch'
import { logRuntimeError } from './logger'

export type ConsentSnapshot = {
  /** False until the settings were read once; every consent reads as "no" until then. */
  loaded: boolean
  browserHistory: boolean
  remoteEmbeddingHost: string | null
  peopleDirectory: Readonly<Record<string, readonly string[]>>
}

const initial: ConsentSnapshot = { loaded: false, browserHistory: false, remoteEmbeddingHost: null, peopleDirectory: {} }

let snapshot: ConsentSnapshot = initial
let loading: Promise<ConsentSnapshot> | null = null
const changes = createChangeSignal()

function publish(next: Partial<ConsentSnapshot>) {
  snapshot = { ...snapshot, ...next }
  changes.notify()
}

export function consentSnapshot(): ConsentSnapshot {
  return snapshot
}

export function subscribeConsents(listener: () => void): () => void {
  return changes.subscribe(listener)
}

/** Reads the settings again and publishes what they hold. A failed read leaves the snapshot as it was. */
function reloadConsents(): Promise<ConsentSnapshot> {
  loading = (async () => {
    try {
      const settings = await Promise.resolve(corePlatformApi()?.readAppSettings())
      publish({
        loaded: true,
        browserHistory: browserHistoryConsented(settings),
        remoteEmbeddingHost: remoteEmbeddingConsentHost(settings),
        peopleDirectory: peopleDirectoryConsentMap(settings),
      })
      return snapshot
    } catch (error) {
      logRuntimeError('settings.consent_read_failed', error)
      return snapshot
    }
  })()
  return loading
}

/** The snapshot, read from settings the first time it is needed. */
export function loadConsents(): Promise<ConsentSnapshot> {
  if (snapshot.loaded) return Promise.resolve(snapshot)
  return loading ?? reloadConsents()
}

/** Test-only: forgets the snapshot so the next use reads settings again. */
export function resetConsentStoreForTests(): void {
  snapshot = initial
  loading = null
  changes.clear()
}

export function setBrowserHistoryConsent(granted: boolean): void {
  publish({ browserHistory: granted })
  queueAppSettingsPatch({ [consentSettingKeys['browser-history']]: granted })
}

/** Allows `host` (null withdraws it) to receive vault text for embedding. */
export function setRemoteEmbeddingConsentHost(host: string | null): void {
  publish({ remoteEmbeddingHost: host })
  queueAppSettingsPatch({ [consentSettingKeys['remote-embedding']]: host })
}

export async function peopleDirectoryConsented(vaultKey: string, origin: string): Promise<boolean> {
  if (!origin) return false
  const { peopleDirectory } = await reloadConsents()
  return peopleDirectory[vaultKey]?.includes(origin) === true
}

async function grantPeopleDirectoryConsent(vaultKey: string, origin: string): Promise<void> {
  const { peopleDirectory } = await reloadConsents()
  const origins = [...new Set([...(peopleDirectory[vaultKey] ?? []), origin])]
  await writeAppSettingsEntry(consentSettingKeys['people-directory'], vaultKey, origins)
  publish({ peopleDirectory: { ...snapshot.peopleDirectory, [vaultKey]: origins } })
}

export async function revokePeopleDirectoryConsent(vaultKey: string): Promise<void> {
  await writeAppSettingsEntry(consentSettingKeys['people-directory'], vaultKey, undefined)
  const { [vaultKey]: _revoked, ...rest } = snapshot.peopleDirectory
  publish({ peopleDirectory: rest })
}

/** Asks the person (the platform confirm, the owner's words) and stores a yes. True when allowed. */
export async function askPeopleDirectoryConsent(vaultKey: string, origin: string): Promise<boolean> {
  const confirmed = await confirmDestructiveAction(consentWords['people-directory'].prompt(new URL(origin).host))
  if (!confirmed) return false
  await grantPeopleDirectoryConsent(vaultKey, origin)
  return true
}
