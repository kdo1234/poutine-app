/**
 * C15: the one reader of a response body. Callers parse SSE or NDJSON here.
 * A malformed JSON chunk is an error event that still carries the bytes, never
 * a thrown JSON.parse and never a skip that drops the line. Byte downloads use
 * readBodyChunks so getReader stays in this file.
 */
import { markdownTextLines } from './markdownLineEndings'

export type StreamJsonEvent =
  | { type: 'json'; value: unknown; event: string }
  | { type: 'done' }
  | { type: 'error'; message: string; data: string }

type ByteSource = Response | ReadableStream<Uint8Array> | null | undefined

type ReadOptions = { signal?: AbortSignal; maxBufferedBytes?: number }

function bodyOf(source: ByteSource): ReadableStream<Uint8Array> | null {
  if (!source) return null
  if (typeof source === 'object' && 'ok' in source && 'body' in source) return source.body
  return source
}

/** Raw body bytes. Cancels the reader when `signal` aborts or the consumer stops. */
export async function* readBodyChunks(source: ByteSource, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
  const body = bodyOf(source)
  if (!body) return
  const reader = body.getReader()
  // best-effort: cancelling the reader when the signal aborts is cleanup
  const onAbort = () => { void reader.cancel().catch(() => undefined) }
  if (signal) signal.addEventListener('abort', onAbort, { once: true })
  try {
    for (;;) {
      if (signal?.aborted) return
      const { done, value } = await reader.read()
      if (done) return
      if (value && value.byteLength > 0) yield value
    }
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort)
    // best-effort: cancelling the reader when the read ends is cleanup
    void reader.cancel().catch(() => undefined)
  }
}

function tooLarge(buffer: string): StreamJsonEvent {
  return { type: 'error', message: 'The stream sent a chunk that is too large.', data: buffer.slice(0, 200) }
}

function parseJsonData(data: string, event: string): StreamJsonEvent {
  if (data === '[DONE]') return { type: 'done' }
  try {
    return { type: 'json', value: JSON.parse(data) as unknown, event }
  } catch {
    return { type: 'error', message: 'The stream sent a chunk that is not JSON.', data }
  }
}

/** Complete lines, keeping a trailing partial line in `rest`. A final newline yields every line. */
function takeCompleteLines(buffer: string): { lines: string[]; rest: string } {
  const lines = markdownTextLines(buffer)
  if (/(?:\r\n|\r|\n)$/u.test(buffer)) return { lines, rest: '' }
  return { lines: lines.slice(0, -1), rest: lines.at(-1) ?? '' }
}

/** NDJSON objects. A bad line is an error event; later lines still arrive. */
export async function* readNdjson(source: ByteSource, options: ReadOptions = {}): AsyncGenerator<StreamJsonEvent> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of readBodyChunks(source, options.signal)) {
    buffer += decoder.decode(chunk, { stream: true })
    if (options.maxBufferedBytes && buffer.length > options.maxBufferedBytes) {
      yield tooLarge(buffer)
      return
    }
    const split = takeCompleteLines(buffer)
    buffer = split.rest
    for (const line of split.lines) {
      if (!line.trim()) continue
      yield parseJsonData(line, '')
    }
  }
  buffer += decoder.decode()
  if (buffer.trim()) yield parseJsonData(buffer, '')
}

type SseBlock = { event: string; data: string }

function parseSseBlock(raw: string): SseBlock {
  let event = ''
  const data: string[] = []
  for (const line of markdownTextLines(raw)) {
    if (!line || line.startsWith(':')) continue
    if (line.startsWith('event:')) event = line.slice(6).trimStart()
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  return { event, data: data.join('\n') }
}

function takeSseBlocks(buffer: string): { blocks: SseBlock[]; rest: string } {
  const blocks: SseBlock[] = []
  let rest = buffer
  for (;;) {
    const lf = rest.indexOf('\n\n')
    const crlf = rest.indexOf('\r\n\r\n')
    const useLf = lf >= 0 && (crlf < 0 || lf <= crlf)
    const sep = useLf ? lf : crlf
    if (sep < 0) break
    const width = useLf ? 2 : 4
    blocks.push(parseSseBlock(rest.slice(0, sep)))
    rest = rest.slice(sep + width)
  }
  return { blocks, rest }
}

/**
 * SSE events. `data: [DONE]` is `{ type: 'done' }`. Any other data payload is
 * JSON, or an error event that keeps the payload. Comment lines are ignored.
 */
export async function* readSseEvents(source: ByteSource, options: ReadOptions = {}): AsyncGenerator<StreamJsonEvent> {
  const decoder = new TextDecoder()
  let buffer = ''
  const emit = function* (blocks: SseBlock[]): Generator<StreamJsonEvent> {
    for (const block of blocks) {
      if (!block.data) continue
      yield parseJsonData(block.data, block.event)
    }
  }
  for await (const chunk of readBodyChunks(source, options.signal)) {
    buffer += decoder.decode(chunk, { stream: true })
    if (options.maxBufferedBytes && buffer.length > options.maxBufferedBytes) {
      yield tooLarge(buffer)
      return
    }
    const split = takeSseBlocks(buffer)
    buffer = split.rest
    yield* emit(split.blocks)
  }
  buffer += decoder.decode()
  if (buffer.trim()) yield* emit(takeSseBlocks(`${buffer}\n\n`).blocks)
}
