import { useCallback, useEffect, useState } from 'react'
import { permissionName } from '../domain/permissions'
import { readablePermissionKinds, readPermissionState, type PermissionState, type ReadablePermissionKind } from '../platform/permissionStates'
import { corePlatformApi } from '../platform/platformApi'
import { reportUiPromiseFailure } from '../app/appNoticeStore'
import type { GlobalShortcutStatus } from '../platform/hostIntegrationTypes'
import { Pill, StatusLine } from './FormAtoms'
import { TextButton } from './TextButton'

const stateWords: Record<PermissionState, string> = {
  granted: 'Allowed',
  denied: 'Blocked',
  prompt: 'Not asked yet',
  unknown: 'Unknown',
}

/** One permission's state (Z13): Allowed, Blocked with a way into the system's settings, Not asked yet, or Unknown. */
export function PermissionStateRow({ kind, state }: { kind: ReadablePermissionKind, state: PermissionState }) {
  const name = permissionName(kind)
  return (
    <div className="settings-security-auth-row" data-permission={kind}>
      <span className="settings-security-auth-copy">
        <strong>{name}</strong>
        {state === 'denied' ? <small>Poutine cannot use it until you allow it in the system settings.</small> : null}
      </span>
      <Pill ariaLabel={`${name}: ${stateWords[state]}`}>{stateWords[state]}</Pill>
      {state === 'denied' && corePlatformApi()?.openPermissionSettings
        ? <TextButton type="button" onClick={() => { void corePlatformApi()?.openPermissionSettings(kind).catch((error: unknown) => { reportUiPromiseFailure(error) }) }}>Open System Settings</TextButton>
        : null}
    </div>
  )
}

/** L1964: one system-wide shortcut, registered or not (another app may hold the keys). */
export function GlobalShortcutRow({ shortcut }: { shortcut: GlobalShortcutStatus }) {
  return (
    <div className="settings-security-auth-row" data-global-shortcut={shortcut.id}>
      <span className="settings-security-auth-copy">
        <strong>{shortcut.label}</strong>
        <small>{shortcut.accelerator}</small>
      </span>
      {shortcut.registered
        ? <Pill ariaLabel={`${shortcut.label}: Registered`}>Registered</Pill>
        : <StatusLine error role="status">Not registered: another app may be using this shortcut</StatusLine>}
    </div>
  )
}

/** Settings › Permissions: what the system lets Poutine use, read again when the window regains focus after a trip to the system settings. */
export function PermissionStatesSettings() {
  const [states, setStates] = useState<Partial<Record<ReadablePermissionKind, PermissionState>>>({})
  const [shortcuts, setShortcuts] = useState<GlobalShortcutStatus[]>([])
  const refresh = useCallback(async () => {
    const shortcutStatus = corePlatformApi()?.globalShortcutStatus()
    try {
      if (shortcutStatus) setShortcuts(await shortcutStatus)
    } catch (error) {
      reportUiPromiseFailure(error)
    }
    const entries = await Promise.all(readablePermissionKinds.map(async (kind) => [kind, await readPermissionState(kind)] as const))
    setStates(Object.fromEntries(entries))
  }, [])
  useEffect(() => {
    const onFocus = () => { void refresh() }
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [refresh])
  return (
    <section className="settings-section" aria-labelledby="settings-permissions-heading">
      <h2 id="settings-permissions-heading">Permissions</h2>
      {readablePermissionKinds.map((kind) => <PermissionStateRow key={kind} kind={kind} state={states[kind] ?? 'unknown'} />)}
      {shortcuts.map((shortcut) => <GlobalShortcutRow key={shortcut.id} shortcut={shortcut} />)}
    </section>
  )
}
