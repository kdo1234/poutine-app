import { describe, expect, it, vi } from 'vitest'
import { CodedError } from '../domain/errorText/errorCore'
import { crossedIpcRejection } from '../test/ipcCrossing'
import { decodeIpcBridge, decodeIpcError, encodeIpcError, ipcChannelOf } from './ipcErrorTransport'

describe('ipcErrorTransport (R14: one IPC error transport)', () => {
  it('a coded failure reaches the page as a CodedError with its code, name, message and channel', () => {
    const thrown = Object.assign(new Error('The speech helper is not accepting commands.'), { name: 'SpeechHelperError', code: 'helper-crashed' })
    const received = crossedIpcRejection('speech:start', thrown)
    expect(received).toBeInstanceOf(CodedError)
    expect(received).toMatchObject({ name: 'SpeechHelperError', message: 'The speech helper is not accepting commands.', code: 'helper-crashed' })
    expect(ipcChannelOf(received)).toBe('speech:start')
  })

  it.each([
    ['a Node errno', Object.assign(new Error("ENOENT: no such file or directory, open '/v/settings.yaml'"), { code: 'ENOENT' }), { name: 'Error', code: 'ENOENT' }],
    ['an underscore code', Object.assign(new TypeError('The "path" argument must be of type string.'), { code: 'ERR_INVALID_ARG_TYPE' }), { name: 'TypeError', code: 'ERR_INVALID_ARG_TYPE' }],
    ['a camelCase code (Apple Foundation Models reasons)', Object.assign(new Error('Turn on Apple Intelligence in Settings.'), { code: 'appleIntelligenceNotEnabled' }), { name: 'Error', code: 'appleIntelligenceNotEnabled' }],
    ['an error table code (HUB1, dotted)', new CodedError('ipc.bad-argument', 'Poutine refused a malformed request from its window.'), { name: 'CodedError', code: 'ipc.bad-argument' }],
    ['a name with a space and a code with a colon', Object.assign(new Error('x'), { name: 'Bad Name', code: 'E:1' }), { name: 'Bad Name', code: 'E:1' }],
  ])('carries %s across the boundary', (_label, thrown, expected) => {
    expect(crossedIpcRejection('vault:readFile', thrown)).toMatchObject({ ...expected, message: thrown.message })
  })

  it('an uncoded failure, or a non-Error, reaches the page as a plain Error with its message and channel', () => {
    const received = crossedIpcRejection('app:readGitBranch', new TypeError('spawn git'))
    expect(received).not.toBeInstanceOf(CodedError)
    expect(received).toMatchObject({ name: 'TypeError', message: 'spawn git' })
    expect((received as { code?: unknown }).code).toBeUndefined()
    expect(ipcChannelOf(received)).toBe('app:readGitBranch')
    expect(crossedIpcRejection('app:x', Object.assign(new Error('numeric'), { code: 42 }))).not.toBeInstanceOf(CodedError)
    expect(crossedIpcRejection('app:x', 'text')).toMatchObject({ message: 'text' })
  })

  it('keeps an empty message, a multi-line message and one that looks like the form', () => {
    expect((crossedIpcRejection('a:b', new Error('')) as Error).message).toBe('')
    expect((crossedIpcRejection('a:b', new Error('line one\nline two')) as Error).message).toBe('line one\nline two')
    const nested = encodeIpcError('inner:channel', new Error('inner')).message
    expect(crossedIpcRejection('outer:channel', new Error(nested))).toMatchObject({ message: nested })
  })

  it('passes through an error that never crossed a handler, a malformed form and a non-Error', () => {
    const local = new Error('local')
    expect(decodeIpcError(local)).toBe(local)
    expect(ipcChannelOf(local)).toBeUndefined()
    const malformed = new Error('poutine-ipc-error:{"channel":1}')
    expect(decodeIpcError(malformed)).toBe(malformed)
    expect(decodeIpcError('nope')).toBe('nope')
  })

  it('keeps the channel off the enumerable surface', () => {
    const received = crossedIpcRejection('vault:writeFile', new Error('x'))
    expect(Object.keys(received as object)).not.toContain('ipcChannel')
    expect(JSON.stringify(received)).not.toContain('vault:writeFile')
  })

  it("the page's bridge decodes every method's rejection, nested ones too, and keeps answers and values", async () => {
    const rejectWith = (thrown: unknown) => Promise.reject(new Error(`Error invoking remote method 'vault:readFile': ${String(encodeIpcError('vault:readFile', thrown))}`))
    const unsubscribe = vi.fn()
    const bridge = Object.freeze({
      platform: 'darwin',
      systemLocale: Object.freeze({ tag: 'en-CA' }),
      readFile: () => rejectWith(Object.assign(new Error('missing'), { code: 'ENOENT' })),
      readOk: async (path: string) => `read ${path}`,
      onEvent: () => unsubscribe,
      kernel: Object.freeze({ start: () => rejectWith(new CodedError('learn.kernel-failed', 'The kernel did not start.')) }),
    })
    const page = decodeIpcBridge(bridge)
    await expect(page.readFile()).rejects.toMatchObject({ code: 'ENOENT', message: 'missing' })
    await expect(page.kernel.start()).rejects.toBeInstanceOf(CodedError)
    await expect(page.readOk('/v/a.md')).resolves.toBe('read /v/a.md')
    expect(page.onEvent()).toBe(unsubscribe)
    expect(page.platform).toBe('darwin')
    expect(page.systemLocale).toEqual({ tag: 'en-CA' })
  })
})
