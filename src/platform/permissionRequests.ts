import { isMobileBuild } from '../domain/mobileBuild'
import { permissionDeniedError, type PermissionPlatform } from '../domain/permissions'

/**
 * The one place web code asks the OS for a permission (Z13; concern `permission-owner`). A
 * denial comes back as the permission owner's error (`permission-<kind>`), which the notify
 * owner shows with "Open Settings". iOS asks natively (PermissionRequests.swift).
 */

/** Whose Settings a permission notice points at. */
export function permissionPlatform(): PermissionPlatform {
  return isMobileBuild() ? 'ios' : 'mac'
}

function isDeniedMediaError(error: unknown) {
  const name = error instanceof Error ? error.name : ''
  return name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError'
}

/** Opens the microphone. A denied microphone throws the permission owner's error; any other failure is rethrown. */
export async function openMicrophoneStream(audio: MediaTrackConstraints | true = true): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio })
  } catch (error) {
    if (isDeniedMediaError(error)) throw permissionDeniedError('microphone', permissionPlatform())
    throw error
  }
}

/** Opens a camera (the capture window). A denied camera throws the permission owner's error; any other failure is rethrown. */
export async function openCameraStream(video: MediaTrackConstraints): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ video, audio: false })
  } catch (error) {
    if (isDeniedMediaError(error)) throw permissionDeniedError('camera', permissionPlatform())
    throw error
  }
}

/** Asks for web notifications; true when they may show. A host without the Notification API needs no permission. */
export async function requestWebNotificationPermission(): Promise<boolean> {
  if (typeof Notification === 'undefined') return true
  if (Notification.permission === 'granted') return true
  if (Notification.permission === 'denied') return false
  if (typeof Notification.requestPermission !== 'function') return true
  return (await Notification.requestPermission()) === 'granted'
}
