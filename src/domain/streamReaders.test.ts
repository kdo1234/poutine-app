import { describe, expect, it } from 'vitest'
import { readBodyChunks, readNdjson, readSseEvents } from './streamReaders'

const encoder = new TextEncoder()

function responseOf(chunks: Uint8Array[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  }))
}

function textChunks(parts: string[]): Uint8Array[] {
  return parts.map((part) => encoder.encode(part))
}

describe('stream readers', () => {
  it('reads NDJSON split across chunks and reports a bad line without dropping it', async () => {
    const response = responseOf(textChunks(['{"a":1}\n{nope', '}\n{"b":2}\n']))
    const events = []
    for await (const event of readNdjson(response)) events.push(event)
    expect(events.map((event) => event.type)).toEqual(['json', 'error', 'json'])
    expect(events[0]).toMatchObject({ value: { a: 1 } })
    expect(events[1]).toMatchObject({ type: 'error', data: '{nope}' })
    expect(events[2]).toMatchObject({ value: { b: 2 } })
  })

  it('joins a UTF-8 character split across reads', async () => {
    const bytes = encoder.encode('{"t":"é"}\n')
    const response = responseOf([bytes.slice(0, 8), bytes.slice(8)])
    const events = []
    for await (const event of readNdjson(response)) events.push(event)
    expect(events).toEqual([{ type: 'json', value: { t: 'é' }, event: '' }])
  })

  it('reads SSE JSON, a malformed data line, and [DONE]', async () => {
    const response = responseOf(textChunks([
      'data: {"a":',
      '1}\n\ndata: {not json}\n\ndata: [DONE]\n\n',
    ]))
    const events = []
    for await (const event of readSseEvents(response)) events.push(event)
    expect(events.map((event) => event.type)).toEqual(['json', 'error', 'done'])
    expect(events[1]).toMatchObject({ data: '{not json}' })
  })

  it('yields body bytes from one reader', async () => {
    const response = responseOf(textChunks(['ab', 'c']))
    const decoder = new TextDecoder()
    const parts = []
    for await (const chunk of readBodyChunks(response)) parts.push(decoder.decode(chunk))
    expect(parts).toEqual(['ab', 'c'])
  })
})
