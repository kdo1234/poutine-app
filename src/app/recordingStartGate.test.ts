// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { RecordingStartGate, acquireMicrophoneStream, setUpWithStream } from './recordingStartGate'
import { deferred } from '../test/recordFixtures'
import { at } from '../test/at';

function fakeStream() {
  const tracks = [{ stop: vi.fn() }, { stop: vi.fn() }]
  return { stream: { getTracks: () => tracks } as unknown as MediaStream, tracks }
}



describe('RecordingStartGate', () => {
  it('synchronously rejects a second start while the first is pending', () => {
    const gate = new RecordingStartGate()
    const first = gate.begin()
    expect(first).not.toBeNull()
    expect(gate.isStarting()).toBe(true)
    expect(gate.begin()).toBeNull()
    expect(gate.pendingKind()).toBe('dictation')

    gate.finish(first!)
    expect(gate.isStarting()).toBe(false)
    expect(gate.begin()).not.toBeNull()
  })

  it('invalidates a pending start token when cancelled', () => {
    const gate = new RecordingStartGate()
    const token = gate.begin()!
    gate.cancel()
    expect(gate.isCurrent(token)).toBe(false)
    expect(gate.isStarting()).toBe(false)
    // A late finish for the stale token must not clear a newer start.
    const next = gate.begin()!
    gate.finish(token)
    expect(gate.isStarting()).toBe(true)
    expect(gate.isCurrent(next)).toBe(true)
  })

  it('a cancel for another kind leaves the pending start', () => {
    const gate = new RecordingStartGate()
    const token = gate.begin('dictation')!
    expect(gate.pendingKind()).toBe('dictation')
    gate.cancel('live')
    expect(gate.isCurrent(token)).toBe(true)
    expect(gate.pendingKind()).toBe('dictation')
    gate.cancel('dictation')
    expect(gate.isCurrent(token)).toBe(false)
    expect(gate.pendingKind()).toBeNull()
  })
})

describe('acquireMicrophoneStream', () => {
  it('returns the stream while the start token is still current', async () => {
    const gate = new RecordingStartGate()
    const token = gate.begin()!
    const { stream, tracks } = fakeStream()

    await expect(acquireMicrophoneStream(async () => stream, gate, token)).resolves.toBe(stream)
    expect(at(tracks, 0).stop).not.toHaveBeenCalled()
  })

  it('stops a late stream when the start was cancelled during the permission prompt', async () => {
    const gate = new RecordingStartGate()
    const token = gate.begin()!
    const pending = deferred<MediaStream>()
    const { stream, tracks } = fakeStream()

    const acquired = acquireMicrophoneStream(() => pending.promise, gate, token)
    gate.cancel()
    pending.resolve(stream)

    await expect(acquired).resolves.toBeNull()
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
  })
})

describe('setUpWithStream', () => {
  it('stops the microphone tracks when setup throws after getUserMedia succeeded', () => {
    const { stream, tracks } = fakeStream()
    const cleanup = vi.fn()

    expect(() => setUpWithStream(stream, () => {
      throw new Error('MediaRecorder unsupported')
    }, cleanup)).toThrow('MediaRecorder unsupported')
    expect(tracks.every((track) => track.stop.mock.calls.length === 1)).toBe(true)
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('returns the setup result and leaves tracks running on success', () => {
    const { stream, tracks } = fakeStream()
    expect(setUpWithStream(stream, () => 'ok', vi.fn())).toBe('ok')
    expect(at(tracks, 0).stop).not.toHaveBeenCalled()
  })
})
