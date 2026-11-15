/**
 * Main's one way to send a window an event (X#8 gap 3, SEC-1): the channel is a row of
 * src/platform/ipcEvents.ts and the payload is that row's tuple, so a send that disagrees with
 * the preload's listener does not type-check. No `electron` import: a module that sends takes
 * an `IpcEventTarget` (a WebContents) and its tests stay DOM-clean.
 */
import type { IpcEventArgs, IpcEventChannel } from '../src/platform/ipcEvents'

/** What an event goes to: a window's WebContents (or an IPC event's `sender`). */
export type IpcEventTarget = { send(channel: string, ...args: unknown[]): void }
/** What a port-carrying event goes to (WebContents.postMessage). */
export type IpcPortEventTarget<P> = { postMessage(channel: string, message: unknown, transfer?: P[]): void }

/** A sender of any table event to a fixed set of windows (main's broadcast, a vault's windows). */
export type IpcEventBroadcast = <C extends IpcEventChannel>(channel: C, ...args: IpcEventArgs<C>) => void

/** A run's event payload before the sender stamps its `requestId` on (each member of a union keeps its own fields). */
export type WithoutRequestId<T> = T extends unknown ? Omit<T, 'requestId'> : never

export function sendIpcEvent<C extends IpcEventChannel>(target: IpcEventTarget, channel: C, ...args: IpcEventArgs<C>): void {
  target.send(channel, ...args)
}

/** A one-payload event carrying transferred ports (a MessagePort can't go through `send`). */
export function postIpcEvent<C extends IpcEventChannel, P>(target: IpcPortEventTarget<P>, channel: C, message: IpcEventArgs<C>[0], ports: P[]): void {
  target.postMessage(channel, message, ports)
}
