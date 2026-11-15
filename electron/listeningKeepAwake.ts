/**
 * Learn listening mode on the Mac (docs/learn/listening-mode-design.md, "Mac in bed"): while the
 * renderer player is playing it asks main to hold `powerSaveBlocker('prevent-app-suspension')` so the
 * Mac doesn't idle-sleep mid-walk (the display may still sleep; closing the lid still sleeps it). One
 * hold per window, released when it pauses or stops, and when the window goes away.
 */
import type { PowerSaveBlockerLike } from './lanSyncPowerPolicy'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

type Sender = { id: number; once?(event: 'destroyed', listener: () => void): unknown }
type IpcLike = Pick<IpcRegistrar<{ sender: Sender }>, 'handle'>

export const listeningKeepAwakeChannel = 'learn:listening-keep-awake'

export interface ListeningKeepAwake {
  set(senderId: number, active: boolean): void
  /** Window ids holding the assertion now. */
  holders(): number[]
  dispose(): void
}

export function createListeningKeepAwake(blocker: PowerSaveBlockerLike): ListeningKeepAwake {
  const holds = new Map<number, number>()
  const release = (senderId: number) => {
    const id = holds.get(senderId)
    if (id === undefined) return
    holds.delete(senderId)
    blocker.stop(id)
  }
  return {
    set(senderId, active) {
      if (!active) return release(senderId)
      if (!holds.has(senderId)) holds.set(senderId, blocker.start('prevent-app-suspension'))
    },
    holders: () => [...holds.keys()],
    dispose() {
      for (const senderId of [...holds.keys()]) release(senderId)
    },
  }
}

export function registerListeningKeepAwakeIpc(ipc: IpcLike, keepAwake: ListeningKeepAwake): void {
  const watched = new Set<number>()
  ipc.handle(listeningKeepAwakeChannel, (event, active) => {
    const { sender } = event
    if (active === true && !watched.has(sender.id)) {
      watched.add(sender.id)
      sender.once?.('destroyed', () => {
        watched.delete(sender.id)
        keepAwake.set(sender.id, false)
      })
    }
    keepAwake.set(sender.id, active === true)
    return { ok: true as const }
  })
}
