// Start guard for microphone capture.
//
// Starting a recording awaits a permission prompt / getUserMedia / a native
// start call, and `recording` state only flips after that resolves. Without a
// synchronous guard a second click in that window starts a second capture
// (natively this kills the first), and a stop/teardown issued in that window
// cannot reach the capture that is still starting, so the microphone stays on.
//
// begin() claims the start slot synchronously and returns a generation token.
// cancel() invalidates the pending start; the starter checks isCurrent(token)
// after every await and tears down whatever it acquired late.

export type RecordingStartKind = 'dictation' | 'live'

export class RecordingStartGate {
  private generation = 0
  private startingKind: RecordingStartKind | null = null

  begin(kind: RecordingStartKind = 'dictation'): number | null {
    if (this.startingKind) return null
    this.generation += 1
    this.startingKind = kind
    return this.generation
  }

  finish(token: number) {
    if (token === this.generation) this.startingKind = null
  }

  // Cancel the pending start (of the given kind, or any kind).
  cancel(kind?: RecordingStartKind) {
    if (!this.startingKind) return
    if (kind && this.startingKind !== kind) return
    this.generation += 1
    this.startingKind = null
  }

  isCurrent(token: number) {
    return token === this.generation && this.startingKind !== null
  }

  isStarting() {
    return this.startingKind !== null
  }

  /** The start that is waiting on the permission prompt, if any. */
  pendingKind(): RecordingStartKind | null {
    return this.startingKind
  }
}

function stopMediaStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop())
}

// Resolves the microphone stream, or null (with the tracks already stopped)
// when the start was cancelled while the permission prompt was open.
export async function acquireMicrophoneStream(
  openStream: () => Promise<MediaStream>,
  gate: RecordingStartGate,
  token: number,
): Promise<MediaStream | null> {
  const stream = await openStream()
  if (gate.isCurrent(token)) return stream
  stopMediaStream(stream)
  return null
}

// Runs the post-getUserMedia setup (recorder, audio meter). If it throws, the
// tracks are stopped and cleanup runs before the error propagates, so a failed
// start never leaves the microphone on.
export function setUpWithStream<T>(stream: MediaStream, setup: () => T, cleanup: () => void): T {
  try {
    return setup()
  } catch (error) {
    stopMediaStream(stream)
    cleanup()
    throw error
  }
}
