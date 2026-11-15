/**
 * The device store (STORE-3, UI-2): the one module that touches this device's browser storage.
 * `deviceStorageKeys` is the whole list of keys the device keeps and what each one is:
 * - preference: a choice the person made on this device (never synced);
 * - dev-flag: a switch for diagnostics or a mock, read where it is used;
 * - state: data the app keeps for itself (an id, a lease, a player's saved position).
 * A blocked or missing storage reads as `null`: a local preference never stops the app.
 * Lease keys are a family (`poutine.<purpose>.lease:...`, src/services/routineRunLease.ts): the
 * family is built there and read through `deviceStorage()`.
 */
export type DeviceStorageKind = 'preference' | 'dev-flag' | 'state'

export const deviceStorageKeys = {
  phoneSwipeDebug: { name: 'poutine.debug.phoneSwipe', kind: 'dev-flag' },
  chatScrollDebug: { name: 'poutine.chatScrollDebug', kind: 'dev-flag' },
  mockTracker: { name: 'poutine.trackerMirror.mockTracker', kind: 'dev-flag' },
  appMode: { name: 'poutine.app.mode.v1', kind: 'preference' },
  projectTreeCollapsed: { name: 'poutine.projectTree.collapsed.v1', kind: 'preference' },
  keptOllamaDigests: { name: 'poutine.onDeviceModels.keptOllamaDigests.v1', kind: 'preference' },
  learnActivityCollapsed: { name: 'poutine.learn.activityCollapsed.v1', kind: 'preference' },
  learnPlaces: { name: 'poutine.learn.places.v1', kind: 'preference' },
  learnStepwise: { name: 'poutine.learn.stepwiseWorkedExamples.v1', kind: 'preference' },
  learnSound: { name: 'poutine.learn.sound.v1', kind: 'preference' },
  learnVolume: { name: 'poutine.learn.volume.v1', kind: 'preference' },
  learnHaptics: { name: 'poutine.learn.haptics.v1', kind: 'preference' },
  learnWalkLength: { name: 'poutine.learn.listening.walkLength.v1', kind: 'preference' },
  learnWrapCode: { name: 'poutine.learn.wrapCode.v1', kind: 'preference' },
  captureCameraId: { name: 'poutine.capture.cameraId.v1', kind: 'preference' },
  captureAutoCapture: { name: 'poutine.capture.autoCapture.v1', kind: 'preference' },
  captureDocumentMode: { name: 'poutine.capture.documentMode.v1', kind: 'preference' },
  captureDockSide: { name: 'poutine.capture.dockSide.v1', kind: 'preference' },
  routineDeviceId: { name: 'poutine.routine.deviceId', kind: 'state' },
  listeningState: { name: 'poutine.learn.listening.v1', kind: 'state' },
  listeningEvents: { name: 'poutine.learn.listening.events.v1', kind: 'state' },
} as const satisfies Record<string, { name: string; kind: DeviceStorageKind }>

export type DeviceStorageKeyId = keyof typeof deviceStorageKeys

/** This device's browser storage, or null where it is missing or blocked (a private window, a preview). */
export function deviceStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    // best-effort: a local preference: a blocked storage reads as none
    return null
  }
}
