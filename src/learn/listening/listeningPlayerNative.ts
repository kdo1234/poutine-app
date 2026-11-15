import { registerPlugin } from '@capacitor/core'
import { isNativePluginAvailable } from '../../platform/nativePluginAvailability'
import type {
  PoutineListeningPlayerPlayerState,
  PoutineListeningPlayerPluginContract,
} from '../../platform/nativeContracts.generated'
import { learnAudioPath, type ListeningCommand, type ListeningEvent, type ListeningPosition, type ListeningProgram } from './types'

/**
 * Typed wrapper for the iOS ListeningPlayer plugin (ios/PoutinePlugins
 * PoutineListeningPlayerPlugin, contract shared/contracts/native/plugins/PoutineListeningPlayer.json).
 * Native code owns playback on iOS because the WebView is suspended while the
 * phone is locked; the screen mirrors `stateChange` and drains the event log
 * when the app comes back. Everywhere else (web, Electron) every call is a
 * no-op that reports the idle state: the Mac plays through the renderer player.
 */
const PoutineListeningPlayer = registerPlugin<PoutineListeningPlayerPluginContract>('PoutineListeningPlayer')

const listeningPlayerPluginName = 'PoutineListeningPlayer'

export type ListeningPlayerState = PoutineListeningPlayerPlayerState

export interface ListeningPlayerLoadOptions {
  /** Start playing straight away (default true). */
  autoplay?: boolean
  /** Resume here when it belongs to this program. */
  resume?: ListeningPosition
}

export interface ListeningPlayerNative {
  /** True when the native player is present (the iOS app). */
  isAvailable(): boolean
  /**
   * Loads a walk. `audioBaseUrl` is where the bundled `.m4a` files live: a path under the app's web
   * root (default `learn-audio`) or a file:/http(s): URL. Missing files are read by the system voice.
   * Rejects with `ListeningAudioSessionBusyError` (as `command` does) when it would play while Poutine
   * records (iOS).
   */
  load(program: ListeningProgram, audioBaseUrl?: string, options?: ListeningPlayerLoadOptions): Promise<ListeningPlayerState>
  /** During the quiz pause nextTrack = Got it and previousTrack = Missed it (native side). */
  command(name: ListeningCommand): Promise<ListeningPlayerState>
  setSpeed(rate: number): Promise<ListeningPlayerState>
  state(): Promise<ListeningPlayerState>
  /** Returns and clears the persisted event log. Ids are unique, so applying twice is safe. */
  drainEvents(): Promise<ListeningEvent[]>
  unload(): Promise<ListeningPlayerState>
  /** Subscribes to native state changes; resolves to an unsubscribe function. */
  onStateChange(listener: (state: ListeningPlayerState) => void): Promise<() => void>
}

export const idleListeningPlayerState: ListeningPlayerState = {
  status: 'idle',
  awaitingAnswer: false,
  chapterIndex: 0,
  chapterCount: 0,
  segmentIndex: 0,
  sentenceIndex: 0,
  segmentElapsedMs: 0,
  chapterElapsedMs: 0,
  chapterDurationMs: 0,
  usesSystemVoice: false,
  rate: 1,
  pendingEventCount: 0,
}

const eventTypes = new Set<string>(['graded', 'didntGetIt', 'addedToQueue', 'conceptCompleted', 'position'])

function isListeningEvent(value: unknown): value is ListeningEvent {
  if (typeof value !== 'object' || value === null) return false
  const event = value as { id?: unknown; at?: unknown; type?: unknown }
  return typeof event.id === 'string' && typeof event.at === 'string' && typeof event.type === 'string' && eventTypes.has(event.type)
}

function nativePluginAvailable(): boolean {
  return isNativePluginAvailable(listeningPlayerPluginName)
}

/** The plugin's rejection code when a play is refused because Poutine is recording (APP-5). */
const listeningAudioSessionBusyCode = 'AUDIO_SESSION_BUSY'

/**
 * A load or command that would play, refused because a recording (in this or another window, or a
 * quick capture) holds the iOS audio session. A refused load still loads the walk, paused.
 */
export class ListeningAudioSessionBusyError extends Error {
  readonly code = listeningAudioSessionBusyCode
}

function typedRejection(error: unknown): never {
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === listeningAudioSessionBusyCode) {
    const message = (error as { message?: unknown }).message
    throw new ListeningAudioSessionBusyError(typeof message === 'string' && message !== '' ? message : 'Poutine is recording. Stop the recording to listen.')
  }
  throw error
}

export function createListeningPlayerNative(
  plugin: PoutineListeningPlayerPluginContract = PoutineListeningPlayer,
  isAvailable: () => boolean = nativePluginAvailable,
): ListeningPlayerNative {
  const idle = () => Promise.resolve({ ...idleListeningPlayerState })
  return {
    isAvailable,
    load(program, audioBaseUrl = learnAudioPath, options = {}) {
      if (!isAvailable()) return idle()
      return plugin.load({ program, audioBaseUrl, autoplay: options.autoplay ?? true, ...(options.resume ? { resume: options.resume } : {}) }).catch(typedRejection)
    },
    command(name) {
      return isAvailable() ? plugin.command({ name }).catch(typedRejection) : idle()
    },
    setSpeed(rate) {
      return isAvailable() ? plugin.setSpeed({ rate }) : idle()
    },
    state() {
      return isAvailable() ? plugin.state() : idle()
    },
    async drainEvents() {
      if (!isAvailable()) return []
      const { events } = await plugin.drainEvents()
      return events.filter(isListeningEvent)
    },
    unload() {
      return isAvailable() ? plugin.unload() : idle()
    },
    async onStateChange(listener) {
      if (!isAvailable()) return () => undefined
      const handle = await plugin.addListener('stateChange', listener)
      return () => {
        void handle.remove()
      }
    },
  }
}

/** The app's listening player bridge. */
export const ListeningPlayer: ListeningPlayerNative = createListeningPlayerNative()
