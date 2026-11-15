/**
 * Has this Mac set up LAN sync? (KEYCHAIN-LAZY) Until it has, main never makes a request that
 * reads the LAN helper's Keychain items (`com.poutine.lan-sync`: the device id's lasting copy, the
 * signing and agreement keys, the trust store), so launching the app and opening a vault ask
 * the Keychain for nothing. The helper still runs for the vault's conflict inbox; it loads those
 * items only when a pairing, sync or paired-device request needs them.
 *
 * The record is the app setting `lanTransportPrimed`, written by the window whose command first
 * primes the transport (src/components/useLanSync.ts): a pairing, a scan or a manual sync. Main
 * also latches the set-up the moment such a command reaches it, so a request right after the first
 * pairing never waits on that settings write, and keeps the device id's lasting copy then.
 */
import { commandPrimesSyncTransport } from '../src/app/syncStateMachine'
import type { SyncCommand } from '../src/app/syncBridge'

export type LanSyncSetUp = {
  isSetUp(): boolean
  /** A command from a window: one that primes the transport sets sync up for this process. */
  noteCommand(command: Omit<SyncCommand, 'id'>): void
}

export function createLanSyncSetUp(options: {
  /** The persisted record (`lanTransportPrimed`), read without the Keychain. */
  readSetUp: () => boolean
  /** Runs once per process, at the first priming command: keeps the device id's lasting copy. */
  onSetUp: () => void
}): LanSyncSetUp {
  let latched = false
  return {
    isSetUp: () => latched || options.readSetUp(),
    noteCommand(command) {
      if (latched || !commandPrimesSyncTransport(command)) return
      latched = true
      options.onSetUp()
    },
  }
}
