/**
 * Every IPC handler checks its sender (SEC-1). The preload bridge runs only in
 * the app window's main frame, but a frame inside it (the PDF
 * preview) or a page the window was navigated to must never reach main's
 * channels, so main registers every `ipcMain.handle` / `ipcMain.on` through
 * `createTrustedIpcMain`: a call is served only when its `senderFrame` is a
 * live top-level frame showing the app's own renderer page (`app://poutine`,
 * or the Vite dev server in dev — `isAppOwnNavigationTarget`). Anything else
 * is refused: an invoke rejects, a message is dropped (a sync one answers
 * null). A handler's rejection crosses through the one IPC error transport
 * (src/platform/ipcErrorTransport.ts): a coded error keeps its code. Kept free of the `electron` runtime so it is unit-testable in node.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron'
import { isAppOwnNavigationTarget, type AppOrigin } from './navigationGuard'
import { encodeIpcError } from '../src/platform/ipcErrorTransport'
import { validateIpcArgs, type IpcChannelTable } from '../src/platform/ipcContract'
import type { IpcRegistrar } from '../src/platform/ipcChannels'

const ipcOpStore = new AsyncLocalStorage<string>()

/** The peeled operation id for the current handler turn, if this invoke sent one. */
export function currentIpcOp(): string | undefined {
  return ipcOpStore.getStore()
}

/** Runs `fn` with `op` stored for the handler turn, including its awaits. */
export function runWithIpcOp<T>(op: string | undefined, fn: () => T): T {
  return op === undefined ? fn() : ipcOpStore.run(op, fn)
}

type SenderFrameLike = { url?: unknown; parent?: unknown; isDestroyed?: () => boolean }

/** Is the IPC event from the app window's top-level frame showing the app's own page? */
export function isTrustedIpcSender(event: unknown, origin: AppOrigin): boolean {
  let frame: SenderFrameLike | null | undefined
  try {
    frame = (event as { senderFrame?: SenderFrameLike | null } | null)?.senderFrame
  } catch {
    // best-effort: a frame that cannot be read is not trusted
    return false
  }
  if (!frame || frame.parent) return false
  try {
    if (frame.isDestroyed?.()) return false
  } catch {
    // best-effort: a frame that cannot be read is not trusted
    return false
  }
  return isAppOwnNavigationTarget(frame.url, origin)
}

/** The raw `ipcMain` (or a test double) the wrapper registers on. */
export type RawIpcMain = Pick<IpcMain, 'handle' | 'handleOnce' | 'on' | 'once' | 'removeListener' | 'removeHandler'>

/**
 * X#8: a handler gets the arguments the channel table validated. Its answer is not yet checked
 * against the row's result type: about 40 main handlers answer a wider type than the preload
 * promised (`ok: boolean` for `ok: true`, ...), which is the R14 `ok: false` sweep (paused for the owner;
 * Known gap in docs/technical-guide.md, SEC-1).
 */
export type TrustedIpcMain = IpcRegistrar<IpcMainInvokeEvent, IpcMainEvent>

type AnyListener = (event: never, ...args: never[]) => unknown

/**
 * `ipcMain` with the sender check in front of every handler and listener. Pass it
 * wherever main registers IPC (main.ts calls it `ipcMain`), never the raw one.
 */
export function createTrustedIpcMain(
  ipc: RawIpcMain,
  isTrusted: (event: unknown) => boolean,
  onRejected: (channel: string, reason: 'sender' | 'arguments') => void = () => undefined,
  table: IpcChannelTable,
): TrustedIpcMain {
  const wrappedListeners = new Map<string, Map<AnyListener, AnyListener>>()

  /** X#8: only a table channel of the right kind registers. */
  const assertTableChannel = (channel: string, kind: 'invoke' | 'message') => {
    if (table[channel]?.kind !== kind) throw new Error(`IPC ${kind} channel ${channel} is not in the channel table (src/platform/ipcChannels.ts).`)
  }

  const guardInvoke = (channel: string, listener: AnyListener) => (event: unknown, ...sent: unknown[]) => {
    // The one transport (R14): every rejection, the guard's own included, crosses as encodeIpcError's form.
    try {
      if (!isTrusted(event)) {
        onRejected(channel, 'sender')
        throw new Error(`IPC call to ${channel} refused: the sender is not the app window's own page.`)
      }
      const peeled: { op?: string } = {}
      let args: unknown[]
      try {
        args = validateIpcArgs(table, channel, sent, peeled)
      } catch (error) {
        onRejected(channel, 'arguments')
        throw error
      }
      return runWithIpcOp(peeled.op, () => {
        const result = (listener as (event: unknown, ...args: unknown[]) => unknown)(event, ...args)
        return result instanceof Promise ? result.catch((error: unknown) => { throw encodeIpcError(channel, error) }) : result
      })
    } catch (error) {
      throw encodeIpcError(channel, error)
    }
  }

  const guardMessage = (channel: string, listener: AnyListener) => (event: unknown, ...sent: unknown[]) => {
    let args: unknown[] | null = null
    const peeled: { op?: string } = {}
    if (!isTrusted(event)) onRejected(channel, 'sender')
    else {
      try {
        args = validateIpcArgs(table, channel, sent, peeled)
      } catch {
        onRejected(channel, 'arguments')
      }
    }
    if (!args) {
      // A sync message would otherwise block its sender until a reply; an async one ignores this.
      try { (event as { returnValue?: unknown }).returnValue = null } catch {
        // best-effort: a sync reply that is not a sync message
      }
      return
    }
    runWithIpcOp(peeled.op, () => {
      ;(listener as (event: unknown, ...args: unknown[]) => unknown)(event, ...args)
    })
  }

  const remember = (channel: string, listener: AnyListener, wrapped: AnyListener) => {
    const forChannel = wrappedListeners.get(channel) ?? new Map<AnyListener, AnyListener>()
    forChannel.set(listener, wrapped)
    wrappedListeners.set(channel, forChannel)
    return wrapped
  }

  const trusted = {
    handle(channel: string, listener: AnyListener) {
      assertTableChannel(channel, 'invoke')
      ipc.handle(channel, guardInvoke(channel, listener) as Parameters<IpcMain['handle']>[1])
    },
    handleOnce(channel: string, listener: AnyListener) {
      assertTableChannel(channel, 'invoke')
      ipc.handleOnce(channel, guardInvoke(channel, listener) as Parameters<IpcMain['handleOnce']>[1])
    },
    on(channel: string, listener: AnyListener) {
      assertTableChannel(channel, 'message')
      ipc.on(channel, remember(channel, listener, guardMessage(channel, listener)) as Parameters<IpcMain['on']>[1])
      return trusted
    },
    once(channel: string, listener: AnyListener) {
      assertTableChannel(channel, 'message')
      ipc.once(channel, remember(channel, listener, guardMessage(channel, listener)) as Parameters<IpcMain['once']>[1])
      return trusted
    },
    removeListener(channel: string, listener: AnyListener) {
      const forChannel = wrappedListeners.get(channel)
      const wrapped = forChannel?.get(listener) ?? listener
      forChannel?.delete(listener)
      ipc.removeListener(channel, wrapped as Parameters<IpcMain['removeListener']>[1])
      return trusted
    },
    removeHandler(channel: string) {
      ipc.removeHandler(channel)
    },
  }
  return trusted as unknown as TrustedIpcMain
}
