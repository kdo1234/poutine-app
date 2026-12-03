/**
 * Owner of the long-running Mac speech helper (E2). One signed
 * `PoutineSpeechHelper` process per app run speaks the JSON-lines protocol in
 * shared/contracts/native/speech-helper.json: the renderer streams 16 kHz
 * mono Int16 PCM, the helper runs SpeechAnalyzer and streams volatile/final
 * text back. No per-call process start or codesign, no ffmpeg/Python, and no
 * audio file anywhere. Every failure (missing binary, crash, timeout, engine
 * error) reaches the renderer as an error — never a silent "no speech".
 * The same process also serves Apple Foundation Models (E3): its client
 * (electron/appleFoundationModelsClient.ts) uses `request` / `notify` below,
 * so speech and the on-device LLM share one long-lived helper.
 */
import { speechHelperEventKinds, type SpeechHelperCommandWire, type SpeechHelperEventWire } from '../src/platform/nativeContracts.generated'
import { decodeJsonOrThrow, isArrayOf, isBoolean, isNumber, isOptional, isShape, isString, isStringArray } from '../src/domain/jsonDecode'
import { parseSpeechAvailabilityReasonCode } from '../src/domain/speechModelDownload'
import { markdownTextLines } from '../src/domain/markdownLineEndings'
import { recognizerUnavailableError } from '../src/services/sourcePageStore'

const isSpeechHelperEvent = isShape<SpeechHelperEventWire>({
  kind: (value): value is SpeechHelperEventWire['kind'] => speechHelperEventKinds.some((kind) => kind === value),
  id: isOptional(isString),
  text: isOptional(isString),
  markdown: isOptional(isString),
  blocks: isOptional(isArrayOf(isShape<OcrBlock>({
    text: isString,
    box: isShape<OcrBox>({ x: isNumber, y: isNumber, w: isNumber, h: isNumber }),
    confidence: isNumber,
  }))),
  data: isOptional(isString),
  message: isOptional(isString),
  fatal: isOptional(isBoolean),
  code: isOptional(isString),
  state: isOptional(isString),
  languages: isOptional(isStringArray),
  managedBySystem: isOptional(isBoolean),
  reason: isOptional(isString),
  reasonCode: isOptional(isString),
  fraction: isOptional(isNumber),
  version: isOptional(isNumber),
  engine: isOptional(isString),
})
import { appendEncodedText, utf8ChunkDecoder } from './commandRunner'
import { missingHelperMessage } from './missingHelper'
import { base64ToBytes, bytesToBase64 } from '../src/platform/base64Bytes'
import type { OcrBlock, OcrBox, RecognizedPage } from '../src/domain/ocrTypes'

export type SpeechHelperChild = {
  stdin: { write(chunk: string): boolean; end(): void } | null
  stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown } | null
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  kill(): boolean
}

export type SpeechHelperHostOptions = {
  executablePath: () => string
  exists: (path: string) => boolean
  spawn: (path: string) => SpeechHelperChild
  startTimeoutMs?: number
  stopTimeoutMs?: number
  requestTimeoutMs?: number
  /** The deadline of a helper process's one-time text recognition preparation (`prepareRecognition`). */
  prepareTimeoutMs?: number
  /**
   * Called with `'start'` when a preparation is still running after `prepareNoticeDelayMs` (the helper's
   * models really are compiling; a prepared helper answers in well under a second and says nothing), and
   * with `'end'` when that preparation finished or failed.
   */
  onPreparation?: (state: 'start' | 'end') => void
  /** How long a preparation runs before `onPreparation('start')` (default 1500 ms). */
  prepareNoticeDelayMs?: number
  log?: (message: string) => void
}

export class SpeechHelperError extends Error {
  readonly code: string
  constructor(message: string, code = 'unknown') {
    super(message)
    this.name = 'SpeechHelperError'
    this.code = code
  }
}

type Waiter = {
  id: string
  settle: (event: SpeechHelperEventWire) => boolean
  timer: ReturnType<typeof setTimeout>
}

let requestCounter = 0

export class SpeechHelperHost {
  private readonly options: Required<Omit<SpeechHelperHostOptions, 'log' | 'onPreparation'>> & Pick<SpeechHelperHostOptions, 'log' | 'onPreparation'>
  private child: SpeechHelperChild | null = null
  private stdoutBuffer = ''
  private stderrTail = ''
  private activeSessionId: string | null = null
  private readonly listeners = new Set<(event: SpeechHelperEventWire) => void>()
  private readonly waiters = new Set<Waiter>()
  /** This helper process's text recognition preparation; null before the first page and after the helper exits. */
  private recognitionPrepared: Promise<void> | null = null

  constructor(options: SpeechHelperHostOptions) {
    this.options = {
      startTimeoutMs: 15_000,
      stopTimeoutMs: 20_000,
      requestTimeoutMs: 15_000,
      // macOS compiles Vision's text models when a helper meets them uncompiled: 28-55 s measured on a loaded Mac.
      prepareTimeoutMs: 120_000,
      prepareNoticeDelayMs: 1500,
      ...options,
    }
  }

  onEvent(listener: (event: SpeechHelperEventWire) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Starts session `id`; resolves once the helper accepts PCM. */
  async start(id: string, options: { language?: string; partials?: boolean } = {}) {
    this.activeSessionId = id
    const answer = this.request({ id, command: 'start', ...(options.language ? { language: options.language } : {}), partials: options.partials ?? true }, (event) => event.kind === 'started' || (event.kind === 'error' && event.fatal === true), this.options.startTimeoutMs)
    const event = await answer
    if (event.kind === 'error') {
      this.activeSessionId = null
      throw new SpeechHelperError(event.message ?? 'Speech recognition could not start.', event.code)
    }
    return { ok: true as const, engine: event.engine ?? 'apple-speechanalyzer' }
  }

  /** Appends 16 kHz mono Int16LE PCM to session `id` (fire-and-forget). */
  pcm(id: string, bytes: Uint8Array) {
    if (id !== this.activeSessionId || bytes.byteLength < 2) return
    this.send({ id, command: 'pcm', data: bytesToBase64(bytes) })
  }

  /**
   * Reads one page image with Apple Vision: the recognized lines as `text` (empty when the image has
   * none), `markdown` and the positioned `blocks`.
   */
  async recognizePage(bytes: Uint8Array): Promise<RecognizedPage> {
    // A preparation that failed or timed out never read the page: the page waits and is read later (CAM-5b).
    await this.prepareRecognition().catch((error: unknown) => { throw recognizerUnavailableError(error instanceof Error ? error.message : String(error)) })
    const event = await this.imageRequest('recognize-page', 'recognizePage', bytes, 'Text recognition failed.').catch((error: unknown) => {
      // A helper that is missing, crashed or silent never read the image: its page is retried, not failed (CAM-5b).
      if (error instanceof SpeechHelperError && error.code === 'helper-crashed') throw recognizerUnavailableError(error.message)
      throw error
    })
    const text = event.text ?? ''
    return { engine: 'apple-vision', text, markdown: event.markdown ?? text, blocks: event.blocks ?? [] }
  }

  /**
   * Prepares Apple Vision text recognition once per helper process, before its first page. macOS
   * compiles Vision's models for the helper's signing identifier on first use, and again after a
   * compile for another identifier dropped them (docs/native-contracts.md); that compile runs under its own deadline (`prepareTimeoutMs`), so a page's
   * `requestTimeoutMs` measures only the reading of that page. A failed preparation is tried again
   * by the next page.
   */
  prepareRecognition(): Promise<void> {
    if (this.recognitionPrepared) return this.recognitionPrepared
    const prepared = (async () => {
      const notify = this.options.onPreparation
      let started = false
      const timer = notify ? setTimeout(() => { started = true; notify('start') }, this.options.prepareNoticeDelayMs) : null
      try {
        await this.runPreparation()
      } finally {
        if (timer) clearTimeout(timer)
        if (started) notify?.('end')
      }
    })()
    this.recognitionPrepared = prepared
    prepared.catch(() => { if (this.recognitionPrepared === prepared) this.recognitionPrepared = null })
    return prepared
  }

  private async runPreparation() {
    const event = await this.request({ id: `prepare-recognition-${++requestCounter}`, command: 'prepareRecognition' }, (event) => event.kind === 'done' || event.kind === 'error', this.options.prepareTimeoutMs)
    if (event.kind === 'error') throw new SpeechHelperError(event.message ?? 'Text recognition could not be prepared.', event.code)
  }

  /** Finds the page in a photo and straightens it: the corrected JPEG, or null when no page rectangle was found. */
  async correctDocument(bytes: Uint8Array): Promise<Uint8Array | null> {
    const event = await this.imageRequest('correct-document', 'correctDocument', bytes, 'Document correction failed.')
    return event.data ? base64ToBytes(event.data) : null
  }

  private async imageRequest(prefix: string, command: 'recognizePage' | 'correctDocument', bytes: Uint8Array, failure: string) {
    const event = await this.request({ id: `${prefix}-${++requestCounter}`, command, data: bytesToBase64(bytes) }, (event) => event.kind === 'done' || event.kind === 'error')
    if (event.kind === 'error') throw new SpeechHelperError(event.message ?? failure, event.code)
    return event
  }

  /** Stops session `id`; resolves after its last final (`ended`). */
  async stop(id: string) {
    if (!this.child) return { ok: true as const }
    const answer = this.request({ id, command: 'stop' }, (event) => event.kind === 'ended', this.options.stopTimeoutMs)
    await answer
    if (this.activeSessionId === id) this.activeSessionId = null
    return { ok: true as const }
  }

  async cancel(id: string) {
    if (!this.child) return { ok: true as const }
    const answer = this.request({ id, command: 'cancel' }, (event) => event.kind === 'ended', this.options.stopTimeoutMs)
    // best-effort: a cancel that fails has already stopped the session
    await answer.catch(() => undefined)
    if (this.activeSessionId === id) this.activeSessionId = null
    return { ok: true as const }
  }

  async availability(language?: string) {
    const id = `availability-${++requestCounter}`
    // request() drops its waiter when the command cannot be sent (no helper built, stdin
    // closed); a waiter left behind rejected 15 s later with nobody listening (random UI walk,
    // desktop seed 15: an unhandled rejection in Electron main).
    const answer = this.request({ id, command: 'availability', ...(language ? { language } : {}) }, (event) => event.kind === 'availability' || event.kind === 'error')
    const event = await answer
    if (event.kind === 'error') throw new SpeechHelperError(event.message ?? 'Speech availability is unknown.', event.code)
    const state = event.state ?? 'unavailable'
    const availability = {
      engine: event.engine ?? 'apple-speechanalyzer',
      state,
      languages: event.languages ?? [],
      managedBySystem: event.managedBySystem ?? true,
    }
    if (state === 'ready') return availability
    // Swift sends only the code; an unlisted or missing code is a typed error, never a sentence to read.
    return { ...availability, reasonCode: parseSpeechAvailabilityReasonCode(event.reasonCode) }
  }

  async prepare(options: { language?: string; consentToSystemDownload?: boolean }, onProgress?: (fraction: number | null) => void) {
    const id = `prepare-${++requestCounter}`
    const unsubscribe = this.onEvent((event) => {
      if (event.id === id && event.kind === 'progress') onProgress?.(typeof event.fraction === 'number' && event.fraction >= 0 ? event.fraction : null)
    })
    try {
      // OS model downloads can take minutes; no timeout here.
      const answer = this.request({ id, command: 'prepare', ...(options.language ? { language: options.language } : {}), ...(options.consentToSystemDownload ? { consentToSystemDownload: true } : {}) }, (event) => event.kind === 'prepared' || event.kind === 'error', 0)
      const event = await answer
      if (event.kind === 'error') throw new SpeechHelperError(event.message ?? 'The speech model could not be installed.', event.code)
      return { ok: true as const }
    } finally {
      unsubscribe()
    }
  }

  /**
   * Sends a request for another client of the shared helper (Foundation
   * Models) and resolves on its terminal event. A helper crash or exit
   * answers with a fatal `helper-crashed` error event; `timeoutMs` 0 waits
   * as long as it takes (generation).
   */
  request(command: SpeechHelperCommandWire, isTerminal: (event: SpeechHelperEventWire) => boolean, timeoutMs = this.options.requestTimeoutMs) {
    const answer = this.waitFor(command.id, isTerminal, timeoutMs, command.command)
    try {
      this.send(command)
    } catch (error) {
      this.dropWaiters(command.id)
      // best-effort: this catch already throws the helper error
      answer.catch(() => undefined)
      throw error
    }
    return answer
  }

  /** Fire-and-forget command (e.g. `llmCancel`); a no-op when the helper is not running. */
  notify(command: SpeechHelperCommandWire) {
    if (this.child) this.send(command)
  }

  shutdown() {
    const child = this.child
    if (!child) return
    try { child.stdin?.write(`${JSON.stringify({ id: 'shutdown', command: 'shutdown' } satisfies SpeechHelperCommandWire)}\n`) } catch {
      // best-effort: a helper that has already gone
    }
    child.stdin?.end()
    this.child = null
    this.recognitionPrepared = null
  }

  private send(command: SpeechHelperCommandWire) {
    const child = this.ensureChild()
    const ok = child.stdin?.write(`${JSON.stringify(command)}\n`)
    if (ok === undefined) throw new SpeechHelperError('The speech helper is not accepting commands.', 'helper-crashed')
  }

  private ensureChild(): SpeechHelperChild {
    if (this.child) return this.child
    const path = this.options.executablePath()
    if (!this.options.exists(path)) {
      throw new SpeechHelperError(missingHelperMessage('speech', path), 'helper-crashed')
    }
    const child = this.options.spawn(path)
    this.child = child
    this.stdoutBuffer = ''
    this.stderrTail = ''
    const decodeStdout = utf8ChunkDecoder()
    const decodeStderr = utf8ChunkDecoder()
    child.stdout?.on('data', (part: Buffer | string) => this.readStdout(decodeStdout(part)))
    child.stderr?.on('data', (part: Buffer | string) => { this.stderrTail = appendEncodedText(this.stderrTail, decodeStderr(part)).slice(-2_000) })
    child.on('error', (error) => this.handleExit(child, `could not start (${error.message})`))
    child.on('exit', (code, signal) => this.handleExit(child, signal ? `stopped by ${signal}` : `exited with code ${code ?? 'unknown'}`))
    return child
  }

  private readStdout(text: string) {
    this.stdoutBuffer = appendEncodedText(this.stdoutBuffer, text)
    let newline = this.stdoutBuffer.indexOf('\n')
    while (newline >= 0) {
      const line = this.stdoutBuffer.slice(0, newline).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(newline + 1)
      if (line) {
        try {
          this.dispatch(decodeJsonOrThrow(line, isSpeechHelperEvent))
        } catch {
          this.options.log?.(`speech helper wrote a non-JSON line (${line.length} chars)`)
        }
      }
      newline = this.stdoutBuffer.indexOf('\n')
    }
  }

  private dispatch(event: SpeechHelperEventWire) {
    for (const waiter of [...this.waiters]) {
      if (event.id === waiter.id && waiter.settle(event)) {
        clearTimeout(waiter.timer)
        this.waiters.delete(waiter)
      }
    }
    for (const listener of this.listeners) listener(event)
  }

  private handleExit(child: SpeechHelperChild, reason: string) {
    if (this.child !== child) return
    this.child = null
    // A new helper process prepares text recognition again.
    this.recognitionPrepared = null
    const detail = markdownTextLines(this.stderrTail.trim()).pop()
    const message = `The speech helper ${reason}${detail ? `: ${detail}` : ''}. Recording stopped; try again.`
    this.options.log?.(`speech helper ${reason}`)
    const ids = new Set([...this.waiters].map((waiter) => waiter.id))
    if (this.activeSessionId) ids.add(this.activeSessionId)
    this.activeSessionId = null
    for (const id of ids) {
      this.dispatch({ kind: 'error', id, message, fatal: true, code: 'helper-crashed' })
      this.dispatch({ kind: 'ended', id })
    }
  }

  private dropWaiters(id: string) {
    for (const waiter of [...this.waiters]) {
      if (waiter.id !== id) continue
      clearTimeout(waiter.timer)
      this.waiters.delete(waiter)
    }
  }

  private waitFor(id: string, matches: (event: SpeechHelperEventWire) => boolean, timeoutMs: number, label: string) {
    return new Promise<SpeechHelperEventWire>((resolve, reject) => {
      const waiter: Waiter = {
        id,
        settle: (event) => {
          if (!matches(event)) return false
          resolve(event)
          return true
        },
        timer: timeoutMs > 0
          ? setTimeout(() => {
            this.waiters.delete(waiter)
            reject(new SpeechHelperError(`The speech helper did not answer ${label} within ${Math.round(timeoutMs / 1000)} s.`, 'helper-crashed'))
          }, timeoutMs)
          : (undefined as unknown as ReturnType<typeof setTimeout>),
      }
      this.waiters.add(waiter)
    })
  }
}
