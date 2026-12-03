import { recognizerUnavailableReason } from '../src/services/sourcePageStore'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SpeechHelperCommandWire, SpeechHelperEventWire } from '../src/platform/nativeContracts.generated'
import { speechHelperCommandNames, speechHelperEventKinds } from '../src/platform/nativeContracts.generated'
import { SpeechHelperHost, type SpeechHelperChild } from './speechHelperHost'

// TS half of shared/contracts/native/speech-helper.json (the Swift half is
// mac/BluetoothSyncHelper/Tests/PoutineSpeechHelperTests).

class FakeHelper extends EventEmitter {
  readonly commands: SpeechHelperCommandWire[] = []
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  ended = false
  /** Answers `prepareRecognition` at once (a helper whose Vision models are compiled); false leaves it to `respond`. */
  prepares = true
  readonly stdin = {
    write: (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const command = JSON.parse(line) as SpeechHelperCommandWire
        this.commands.push(command)
        queueMicrotask(() => this.prepares && command.command === 'prepareRecognition' ? this.emitEvent({ kind: 'done', id: command.id }) : this.respond(command))
      }
      return true
    },
    end: () => { this.ended = true },
  }
  respond: (command: SpeechHelperCommandWire) => void = () => undefined
  emitEvent(event: SpeechHelperEventWire) {
    this.stdout.emit('data', Buffer.from(`${JSON.stringify(event)}\n`))
  }
  kill() { return true }
}

function echoHelper() {
  const helper = new FakeHelper()
  helper.respond = (command) => {
    if (command.command === 'start') helper.emitEvent({ kind: 'started', id: command.id, engine: 'apple-speechanalyzer' })
    if (command.command === 'pcm') helper.emitEvent({ kind: 'volatile', id: command.id, text: 'hello' })
    if (command.command === 'stop') {
      helper.emitEvent({ kind: 'final', id: command.id, text: 'Hello.' })
      helper.emitEvent({ kind: 'ended', id: command.id })
    }
    if (command.command === 'availability') helper.emitEvent({ kind: 'availability', id: command.id, state: 'ready', languages: ['en-US'], managedBySystem: true, engine: 'apple-speechanalyzer' })
  }
  return helper
}

function host(helper: FakeHelper, overrides: Partial<ConstructorParameters<typeof SpeechHelperHost>[0]> = {}) {
  const spawn = vi.fn(() => helper as unknown as SpeechHelperChild)
  return {
    spawn,
    host: new SpeechHelperHost({ executablePath: () => '/helper/PoutineSpeechHelper', exists: () => true, spawn, ...overrides }),
  }
}

describe('SpeechHelperHost (E2)', () => {
  it('matches the generated contract names', () => {
    const contract = JSON.parse(readFileSync(join(__dirname, '../shared/contracts/native/speech-helper.json'), 'utf8')) as { commands: Record<string, unknown>; events: Record<string, unknown> }
    expect([...speechHelperCommandNames].sort()).toEqual(Object.keys(contract.commands).sort())
    expect([...speechHelperEventKinds].sort()).toEqual(Object.keys(contract.events).sort())
  })

  it('spawns one long-running helper, streams PCM as base64 and flushes finals before stop resolves', async () => {
    const helper = echoHelper()
    const { host: speech, spawn } = host(helper)
    const events: SpeechHelperEventWire[] = []
    speech.onEvent((event) => events.push(event))

    await expect(speech.start('s1', { language: 'en-US' })).resolves.toEqual({ ok: true, engine: 'apple-speechanalyzer' })
    speech.pcm('s1', new Uint8Array([1, 0, 2, 0]))
    await speech.stop('s1')
    await speech.start('s2')
    await speech.stop('s2')

    expect(spawn).toHaveBeenCalledTimes(1)
    expect(helper.commands.map((command) => command.command)).toEqual(['start', 'pcm', 'stop', 'start', 'stop'])
    expect(helper.commands[1]).toEqual({ id: 's1', command: 'pcm', data: Buffer.from([1, 0, 2, 0]).toString('base64') })
    expect(events.filter((event) => event.id === 's1').map((event) => event.kind)).toEqual(['started', 'volatile', 'final', 'ended'])
  })

  it('drops PCM for a session that is not active', async () => {
    const helper = echoHelper()
    const { host: speech } = host(helper)
    await speech.start('s1')
    speech.pcm('other', new Uint8Array([1, 0]))
    expect(helper.commands.map((command) => command.command)).toEqual(['start'])
  })

  it('rejects start with the helper error message and code (never a silent no-speech)', async () => {
    const helper = new FakeHelper()
    helper.respond = (command) => {
      helper.emitEvent({ kind: 'error', id: command.id, message: 'On-device speech recognition does not support xx yet.', fatal: true, code: 'unsupported-locale' })
      helper.emitEvent({ kind: 'ended', id: command.id })
    }
    const { host: speech } = host(helper)
    await expect(speech.start('s1', { language: 'xx' })).rejects.toMatchObject({ message: 'On-device speech recognition does not support xx yet.', code: 'unsupported-locale' })
  })

  it('reports a missing helper binary with the build command', async () => {
    const { host: speech } = host(new FakeHelper(), { exists: () => false })
    await expect(speech.start('s1')).rejects.toThrow('This copy of Poutine is incomplete. Reinstall Poutine.')
  })

  // Random UI walk, desktop seed 15: with no helper built, availability() rejected at once,
  // but its timeout waiter stayed armed and rejected 15 s later with nobody listening.
  it('leaves no armed timeout behind when a command cannot be sent', async () => {
    vi.useFakeTimers()
    try {
      const { host: speech } = host(new FakeHelper(), { exists: () => false, requestTimeoutMs: 1_000, startTimeoutMs: 1_000, stopTimeoutMs: 1_000 })
      await expect(speech.availability()).rejects.toThrow(/copy of Poutine is incomplete/)
      await expect(speech.start('s1')).rejects.toThrow(/copy of Poutine is incomplete/)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('turns a helper crash into a fatal helper-crashed error for the active session and respawns next time', async () => {
    const first = echoHelper()
    const second = echoHelper()
    const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
    const speech = new SpeechHelperHost({ executablePath: () => '/helper', exists: () => true, spawn })
    const events: SpeechHelperEventWire[] = []
    speech.onEvent((event) => events.push(event))
    await speech.start('s1')
    first.stderr.emit('data', 'fatal: engine exploded\n')
    first.emit('exit', 6, null)
    expect(events.slice(-2)).toEqual([
      { kind: 'error', id: 's1', message: 'The speech helper exited with code 6: fatal: engine exploded. Recording stopped; try again.', fatal: true, code: 'helper-crashed' },
      { kind: 'ended', id: 's1' },
    ])
    await speech.start('s2')
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('times out a helper that never answers', async () => {
    vi.useFakeTimers()
    try {
      const { host: speech } = host(new FakeHelper(), { startTimeoutMs: 1_000 })
      const started = speech.start('s1')
      const assertion = expect(started).rejects.toMatchObject({ code: 'helper-crashed' })
      await vi.advanceTimersByTimeAsync(1_001)
      await assertion
    } finally {
      vi.useRealTimers()
    }
  })

  it('answers availability and prepare with progress', async () => {
    const helper = echoHelper()
    const base = helper.respond
    helper.respond = (command) => {
      if (command.command === 'prepare') {
        helper.emitEvent({ kind: 'progress', id: command.id, fraction: 0.5 })
        helper.emitEvent({ kind: 'progress', id: command.id, fraction: -1 })
        helper.emitEvent({ kind: 'prepared', id: command.id })
        return
      }
      base(command)
    }
    const { host: speech } = host(helper)
    await expect(speech.availability('en-US')).resolves.toEqual({ engine: 'apple-speechanalyzer', state: 'ready', languages: ['en-US'], managedBySystem: true })
    const progress: Array<number | null> = []
    await speech.prepare({ language: 'en-US', consentToSystemDownload: true }, (fraction) => progress.push(fraction))
    expect(progress).toEqual([0.5, null])
    expect(helper.commands.at(-1)).toMatchObject({ command: 'prepare', language: 'en-US', consentToSystemDownload: true })
  })

  it('carries only the reason code, and an unlisted or missing code is a typed error', async () => {
    const helper = echoHelper()
    helper.respond = (command) => {
      if (command.command !== 'availability') return
      helper.emitEvent({ kind: 'availability', id: command.id, state: 'needsDownload', languages: ['en-US'], managedBySystem: true, engine: 'apple-speechanalyzer', reasonCode: 'assets-needed' })
    }
    const { host: speech } = host(helper)
    await expect(speech.availability()).resolves.toEqual({
      engine: 'apple-speechanalyzer',
      state: 'needsDownload',
      languages: ['en-US'],
      managedBySystem: true,
      reasonCode: 'assets-needed',
    })
    helper.respond = (command) => {
      if (command.command !== 'availability') return
      helper.emitEvent({ kind: 'availability', id: command.id, state: 'needsDownload', languages: [], managedBySystem: true, reasonCode: 'Allow the download in Settings.' })
    }
    await expect(speech.availability()).rejects.toMatchObject({ code: 'unknown-speech-reason' })
    helper.respond = (command) => {
      if (command.command !== 'availability') return
      helper.emitEvent({ kind: 'availability', id: command.id, state: 'unsupported', languages: [], managedBySystem: true })
    }
    await expect(speech.availability()).rejects.toMatchObject({ code: 'unknown-speech-reason' })
  })

  it('reads a page over the same helper: base64 bytes out, the done event\'s text, Markdown and blocks back, an error rejects', async () => {
    const helper = echoHelper()
    const blocks = [{ text: 'Invoice 4821', box: { x: 0.1, y: 0.2, w: 0.5, h: 0.05 }, confidence: 0.9 }]
    helper.respond = (command) => {
      if (command.command !== 'recognizePage') return
      if (command.data === Buffer.from([0x89, 0x50]).toString('base64')) helper.emitEvent({ kind: 'done', id: command.id, text: 'Invoice 4821', markdown: '# Invoice 4821', blocks })
      else if (command.data === Buffer.from([2]).toString('base64')) helper.emitEvent({ kind: 'done', id: command.id, text: 'Plain' })
      else helper.emitEvent({ kind: 'error', id: command.id, message: 'Text recognition failed: The image could not be decoded.', fatal: true, code: 'unknown' })
    }
    const { host: speech, spawn } = host(helper)
    await expect(speech.recognizePage(new Uint8Array([0x89, 0x50]))).resolves.toEqual({ engine: 'apple-vision', text: 'Invoice 4821', markdown: '# Invoice 4821', blocks })
    await expect(speech.recognizePage(new Uint8Array([2]))).resolves.toEqual({ engine: 'apple-vision', text: 'Plain', markdown: 'Plain', blocks: [] })
    await expect(speech.recognizePage(new Uint8Array([1]))).rejects.toThrow('could not be decoded')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(helper.commands.map((command) => command.command)).toEqual(['prepareRecognition', 'recognizePage', 'recognizePage', 'recognizePage'])
    expect(new Set(helper.commands.map((command) => command.id)).size).toBe(4)
  })

  it('prepares text recognition once per helper process, under its own deadline, before the first page', async () => {
    vi.useFakeTimers()
    try {
      const first = echoHelper()
      const second = echoHelper()
      for (const helper of [first, second]) {
        helper.prepares = false
        helper.respond = (command) => {
          // macOS compiling Vision's models for a new helper binary: longer than a page's deadline.
          if (command.command === 'prepareRecognition') setTimeout(() => helper.emitEvent({ kind: 'done', id: command.id }), 40_000)
          if (command.command === 'recognizePage') helper.emitEvent({ kind: 'done', id: command.id, text: 'Page' })
        }
      }
      const spawn = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second)
      const speech = new SpeechHelperHost({ executablePath: () => '/helper', exists: () => true, spawn, requestTimeoutMs: 30_000, prepareTimeoutMs: 120_000 })
      const pages = [speech.recognizePage(new Uint8Array([1])), speech.recognizePage(new Uint8Array([2]))]
      await vi.advanceTimersByTimeAsync(40_000)
      await expect(Promise.all(pages)).resolves.toMatchObject([{ text: 'Page' }, { text: 'Page' }])
      await expect(speech.recognizePage(new Uint8Array([3]))).resolves.toMatchObject({ text: 'Page' })
      expect(first.commands.map((command) => command.command)).toEqual(['prepareRecognition', 'recognizePage', 'recognizePage', 'recognizePage'])
      first.emit('exit', 0, null)
      const again = speech.recognizePage(new Uint8Array([4]))
      await vi.advanceTimersByTimeAsync(40_000)
      await expect(again).resolves.toMatchObject({ text: 'Page' })
      expect(second.commands.map((command) => command.command)).toEqual(['prepareRecognition', 'recognizePage'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when a preparation really runs and when it ends, and says nothing for a prepared helper or a failed one after it ends', async () => {
    vi.useFakeTimers()
    try {
      const run = async (answerAfterMs: number, answer: SpeechHelperEventWire['kind']) => {
        const helper = echoHelper()
        helper.prepares = false
        helper.respond = (command) => {
          if (command.command === 'prepareRecognition') setTimeout(() => helper.emitEvent(answer === 'error' ? { kind: 'error', id: command.id, message: 'no model', fatal: true, code: 'unknown' } : { kind: 'done', id: command.id }), answerAfterMs)
        }
        const states: string[] = []
        const speech = new SpeechHelperHost({ executablePath: () => '/helper', exists: () => true, spawn: () => helper, prepareTimeoutMs: 120_000, onPreparation: (state) => states.push(state) })
        const prepared = speech.prepareRecognition().catch(() => 'failed')
        await vi.advanceTimersByTimeAsync(answerAfterMs)
        await prepared
        return states
      }
      expect(await run(300, 'done')).toEqual([])
      expect(await run(40_000, 'done')).toEqual(['start', 'end'])
      expect(await run(40_000, 'error')).toEqual(['start', 'end'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a preparation that fails or times out leaves the page "unavailable" and is tried again by the next page', async () => {
    vi.useFakeTimers()
    try {
      const helper = echoHelper()
      helper.prepares = false
      let preparations = 0
      helper.respond = (command) => {
        if (command.command === 'prepareRecognition' && ++preparations === 1) helper.emitEvent({ kind: 'error', id: command.id, message: 'Text recognition could not be prepared: no model.', fatal: true, code: 'unknown' })
        if (command.command === 'prepareRecognition' && preparations === 3) helper.emitEvent({ kind: 'done', id: command.id })
        if (command.command === 'recognizePage') helper.emitEvent({ kind: 'done', id: command.id, text: 'Page' })
      }
      const { host: speech } = host(helper, { prepareTimeoutMs: 1_000 })
      const failed = await speech.recognizePage(new Uint8Array([1])).catch((error: unknown) => error)
      expect(recognizerUnavailableReason(failed)).toBe('Text recognition could not be prepared: no model.')
      const silent = speech.recognizePage(new Uint8Array([2])).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(1_001)
      expect(recognizerUnavailableReason(await silent)).toBe('The speech helper did not answer prepareRecognition within 1 s.')
      await expect(speech.recognizePage(new Uint8Array([3]))).resolves.toMatchObject({ text: 'Page' })
      expect(helper.commands.map((command) => command.command)).toEqual(['prepareRecognition', 'prepareRecognition', 'prepareRecognition', 'recognizePage'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a helper that crashes while reading a page is "unavailable" (retry later); one that ran and rejected the image is not', async () => {
    const helper = echoHelper()
    helper.respond = (command) => {
      if (command.command !== 'recognizePage') return
      if (command.data === Buffer.from([1]).toString('base64')) helper.emitEvent({ kind: 'error', id: command.id, message: 'The speech helper exited with code 1.', fatal: true, code: 'helper-crashed' })
      else helper.emitEvent({ kind: 'error', id: command.id, message: 'The image could not be decoded.', fatal: true, code: 'unknown' })
    }
    const { host: speech } = host(helper)
    const crashed = await speech.recognizePage(new Uint8Array([1])).catch((error: unknown) => error)
    expect(recognizerUnavailableReason(crashed)).toBe('The speech helper exited with code 1.')
    const rejected = await speech.recognizePage(new Uint8Array([2])).catch((error: unknown) => error)
    expect(recognizerUnavailableReason(rejected)).toBeNull()
  })

  it('straightens a photographed page over the same helper: the corrected bytes back, null when no page was found, an error rejects', async () => {
    const helper = echoHelper()
    helper.respond = (command) => {
      if (command.command !== 'correctDocument') return
      if (command.data === Buffer.from([1]).toString('base64')) helper.emitEvent({ kind: 'done', id: command.id, data: Buffer.from([0xff, 0xd8]).toString('base64') })
      else if (command.data === Buffer.from([2]).toString('base64')) helper.emitEvent({ kind: 'done', id: command.id })
      else helper.emitEvent({ kind: 'error', id: command.id, message: 'Document correction failed: The image could not be decoded.', fatal: true, code: 'unknown' })
    }
    const { host: speech } = host(helper)
    await expect(speech.correctDocument(new Uint8Array([1]))).resolves.toEqual(new Uint8Array([0xff, 0xd8]))
    await expect(speech.correctDocument(new Uint8Array([2]))).resolves.toBeNull()
    await expect(speech.correctDocument(new Uint8Array([3]))).rejects.toThrow('could not be decoded')
    expect(helper.commands.map((command) => command.command)).toEqual(['correctDocument', 'correctDocument', 'correctDocument'])
  })

  it('shuts the helper down by closing stdin', async () => {
    const helper = echoHelper()
    const { host: speech } = host(helper)
    await speech.start('s1')
    speech.shutdown()
    expect(helper.commands.at(-1)?.command).toBe('shutdown')
    expect(helper.ended).toBe(true)
  })
})
