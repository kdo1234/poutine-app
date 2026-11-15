/**
 * Named, purpose-scoped secret IPC. Replaces the generic `secure:get/set/delete`
 * channels, which let any renderer code (or an XSS) decrypt every stored
 * secret by name.
 *
 * The renderer can only: ask whether a secret is saved, save one, or delete
 * one — each for a specific purpose (provider API key,
 * per-vault remote sync token). No channel returns a secret value. Uses of the
 * secrets happen here in main:
 *   - model-provider HTTP: electron/providerRelay.ts
 *   - remote sync token: `withStoredRemoteSyncToken` fills the helper command
 * Each secret only goes to a destination bound to it (electron/secretDestinations.ts):
 * the one given when it was saved, loopback, or one the user approved in main.
 */
import { isKeyedProvider, keyedProviders, type KeyedProvider } from './providerRelay'
import type { SecretStore } from './secretStore'
import { assertSafeSecretKey } from './security'
import { normalizedSecretDestination, type SecretDestinations } from './secretDestinations'
import { isStrictLoopbackUrl } from '../src/domain/loopbackUrl'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

export const secretIpcChannels = [
  'secrets:providerKeyStatus',
  'secrets:setProviderKey',
  'secrets:deleteProviderKey',
  'secrets:remoteSyncTokenStatus',
  'secrets:setRemoteSyncToken',
  'secrets:deleteRemoteSyncToken',
] as const

const maxSecretLength = 8 * 1024

export function providerKeySecretName(provider: unknown): string {
  if (!isKeyedProvider(provider)) throw new Error('Unknown API key provider.')
  return `apiKey_${provider}`
}

function remoteSyncTokenSecretName(vaultKey: unknown): string {
  if (typeof vaultKey !== 'string' || !vaultKey) throw new Error('Invalid vault key.')
  return assertSafeSecretKey(`remoteSyncToken_${vaultKey}`)
}

function secretValue(value: unknown, label: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) throw new Error(`${label} is empty.`)
  if (trimmed.length > maxSecretLength) throw new Error(`${label} is too long.`)
  return trimmed
}

type IpcLike = Pick<IpcRegistrar<unknown>, 'handle'>

export type SecretIpcDeps = {
  /** Where each stored secret may be sent. */
  destinations: SecretDestinations
}

export function registerSecretIpc(ipc: IpcLike, store: SecretStore, deps: SecretIpcDeps) {
  ipc.handle('secrets:providerKeyStatus', async () => {
    const entries = await Promise.all(keyedProviders.map(async (provider) => [provider, await store.has(providerKeySecretName(provider))] as const))
    return Object.fromEntries(entries) as Record<KeyedProvider, boolean>
  })
  ipc.handle('secrets:setProviderKey', async (_event, provider: unknown, value: unknown, baseUrl?: unknown) => {
    const name = providerKeySecretName(provider)
    await store.set(name, secretValue(value, 'API key'))
    await deps.destinations.bindOnSave(name, originOrEmpty(baseUrl))
    return { ok: true }
  })
  ipc.handle('secrets:deleteProviderKey', async (_event, provider: unknown) => {
    const name = providerKeySecretName(provider)
    await store.delete(name)
    await deps.destinations.clear(name)
    return { ok: true }
  })

  ipc.handle('secrets:remoteSyncTokenStatus', async (_event, vaultKey: unknown) => ({ saved: await store.has(remoteSyncTokenSecretName(vaultKey)) }))
  ipc.handle('secrets:setRemoteSyncToken', async (_event, vaultKey: unknown, token: unknown, remoteUrl?: unknown) => {
    const name = remoteSyncTokenSecretName(vaultKey)
    await store.set(name, secretValue(token, 'Token'))
    await deps.destinations.bindOnSave(name, remoteSyncTokenDestination(remoteUrl))
    return { ok: true }
  })
  ipc.handle('secrets:deleteRemoteSyncToken', async (_event, vaultKey: unknown) => {
    await deleteRemoteSyncTokenSecret(vaultKey, store, deps.destinations)
    return { ok: true }
  })
}

/** The one delete of a vault's stored remote sync token (the IPC handler, and main's carry of an adopted vault id). */
export async function deleteRemoteSyncTokenSecret(vaultKey: unknown, store: Pick<SecretStore, 'delete'>, destinations: Pick<SecretDestinations, 'clear'>): Promise<void> {
  const name = remoteSyncTokenSecretName(vaultKey)
  await store.delete(name)
  await destinations.clear(name)
}

/**
 * Helper commands may reference the stored remote sync token by vault key
 * (`remoteTokenVaultKey`) instead of carrying it; main fills `remoteToken`
 * here so the token never passes through the renderer. A token typed by the
 * user in the Connect form (already in the renderer) takes precedence.
 */
export async function withStoredRemoteSyncToken<T extends { remoteToken?: string; remoteTokenVaultKey?: string; remoteUrl?: string }>(
  command: T,
  store: Pick<SecretStore, 'get'>,
  destinations: Pick<SecretDestinations, 'approve'>,
): Promise<Omit<T, 'remoteTokenVaultKey'>> {
  if (!('remoteTokenVaultKey' in command)) return command
  const { remoteTokenVaultKey, ...rest } = command
  if (rest.remoteToken || !remoteTokenVaultKey) return rest
  // The stored token only goes to the remote it is bound to (https, or loopback).
  const name = remoteSyncTokenSecretName(remoteTokenVaultKey)
  const destination = remoteSyncTokenDestination(rest.remoteUrl)
  if (!destination || !(await destinations.approve(name, destination, 'your remote sync token'))) return rest
  const token = (await store.get(name))?.trim()
  return token ? { ...rest, remoteToken: token } : rest
}

/** A remote URL a sync token may be sent to: https, or http on strict loopback. '' otherwise. */
export function remoteSyncTokenDestination(remoteUrl: unknown): string {
  const destination = normalizedSecretDestination(remoteUrl)
  if (!destination) return ''
  return destination.startsWith('https://') || isStrictLoopbackUrl(destination) ? destination : ''
}

function originOrEmpty(raw: unknown): string {
  const destination = normalizedSecretDestination(raw)
  return destination ? new URL(destination).origin : ''
}
