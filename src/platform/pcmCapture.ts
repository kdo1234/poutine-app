/**
 * Renderer microphone capture as 16 kHz mono Int16 PCM for the Mac speech
 * helper (E2). Audio stays in memory: chunks go straight over IPC to the
 * helper and nothing is recorded to a file.
 */
import { openMicrophoneStream } from './permissionRequests'
import { clamp } from '../domain/clamp'

export const PCM_SAMPLE_RATE = 16_000

export function floatTo16BitPcm(input: Float32Array): Int16Array {
  const output = new Int16Array(input.length)
  for (let index = 0; index < input.length; index += 1) {
    const sample = clamp(input[index] ?? 0, -1, 1)
    output[index] = sample < 0 ? Math.round(sample * 0x8000) : Math.floor(sample * 0x7fff)
  }
  return output
}

/** 0…1 meter level (RMS scaled so normal speech reads ~0.3–0.8). */
export function rmsLevel(samples: Float32Array) {
  if (!samples.length) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  const rms = Math.sqrt(sum / samples.length)
  return Math.min(1, rms === 0 ? 0 : Math.max(0, 1 + Math.log10(rms) / 2.5))
}

/** Groups samples into fixed chunks (default 100 ms at 16 kHz) of little-endian bytes. */
export class PcmChunker {
  readonly samplesPerChunk: number
  private pending: Int16Array
  private length = 0

  constructor(samplesPerChunk = PCM_SAMPLE_RATE / 10) {
    this.samplesPerChunk = samplesPerChunk
    this.pending = new Int16Array(samplesPerChunk)
  }

  push(samples: Int16Array): Uint8Array[] {
    const chunks: Uint8Array[] = []
    let offset = 0
    while (offset < samples.length) {
      const take = Math.min(this.samplesPerChunk - this.length, samples.length - offset)
      this.pending.set(samples.subarray(offset, offset + take), this.length)
      this.length += take
      offset += take
      if (this.length === this.samplesPerChunk) {
        chunks.push(new Uint8Array(this.pending.slice().buffer))
        this.length = 0
      }
    }
    return chunks
  }

  flush(): Uint8Array | null {
    if (!this.length) return null
    const rest = new Uint8Array(this.pending.slice(0, this.length).buffer)
    this.length = 0
    return rest
  }
}

export type PcmCaptureHandlers = {
  onChunk: (bytes: Uint8Array) => void
  onLevel: (level: number) => void
}

export type PcmCapture = { stop(): void }

const workletSource = `
class PoutinePcmTap extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel && channel.length) this.port.postMessage(channel.slice(0))
    return true
  }
}
registerProcessor('poutine-pcm-tap', PoutinePcmTap)
`

/**
 * Opens the microphone and streams 16 kHz mono PCM chunks. A denied
 * microphone throws the permission owner's error (`permission-microphone`). `stop()` releases the microphone and flushes the tail.
 */
export async function startMicrophonePcmCapture(handlers: PcmCaptureHandlers): Promise<PcmCapture> {
  const stream = await openMicrophoneStream({ channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true })
  const context = new AudioContext({ sampleRate: PCM_SAMPLE_RATE })
  const chunker = new PcmChunker()
  let stopped = false
  const accept = (samples: Float32Array) => {
    if (stopped) return
    handlers.onLevel(rmsLevel(samples))
    for (const chunk of chunker.push(floatTo16BitPcm(samples))) handlers.onChunk(chunk)
  }
  let node: AudioNode
  const source = context.createMediaStreamSource(stream)
  try {
    const moduleUrl = URL.createObjectURL(new Blob([workletSource], { type: 'application/javascript' }))
    try {
      await context.audioWorklet.addModule(moduleUrl)
    } finally {
      URL.revokeObjectURL(moduleUrl)
    }
    const worklet = new AudioWorkletNode(context, 'poutine-pcm-tap')
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => accept(event.data)
    node = worklet
  } catch {
    // Fallback where AudioWorklet is unavailable.
    const processor = context.createScriptProcessor(4096, 1, 1)
    processor.onaudioprocess = (event) => accept(event.inputBuffer.getChannelData(0).slice(0))
    node = processor
  }
  source.connect(node)
  // A worklet/processor only runs while connected to the graph; route it into
  // a muted gain so nothing is played back.
  const mute = context.createGain()
  mute.gain.value = 0
  node.connect(mute)
  mute.connect(context.destination)
  return {
    stop() {
      if (stopped) return
      stopped = true
      source.disconnect()
      node.disconnect()
      mute.disconnect()
      stream.getTracks().forEach((track) => track.stop())
      // best-effort: closing the audio context is cleanup
      void context.close().catch(() => undefined)
      const rest = chunker.flush()
      if (rest) handlers.onChunk(rest)
      handlers.onLevel(0)
    },
  }
}
