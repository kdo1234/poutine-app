import { describe, expect, it } from 'vitest'
import { ownFile } from './45-set-timeout-zero.mjs'
import { setTimeoutZeroCount } from '../../lib/setTimeoutZero.mjs'

describe('set-timeout-zero codemod', () => {
  it('counts a zero delay and not a socket timeout or a real delay', () => {
    expect(setTimeoutZeroCount('setTimeout(() => f(), 0)\n')).toBe(1)
    expect(setTimeoutZeroCount('window.setTimeout(ready, 0)\n')).toBe(1)
    expect(setTimeoutZeroCount('setTimeout(fn)\n')).toBe(1)
    expect(setTimeoutZeroCount('socket.setTimeout(500)\n')).toBe(0)
    expect(setTimeoutZeroCount('setTimeout(fn, 10)\n')).toBe(0)
    expect(setTimeoutZeroCount('setTimeout(fn, 1)\n')).toBe(0)
  })

  it('turns a UI zero-delay call into requestFrame and keeps a stored id', () => {
    const source = [
      "import { useEffect } from 'react'",
      'export function Field() {',
      '  useEffect(() => { window.setTimeout(() => input.focus(), 0) }, [])',
      '  const timer = window.setTimeout(() => save(), 0)',
      '  return timer',
      '}',
    ].join('\n')
    const next = ownFile(source, 'src/components/Field.tsx')
    expect(setTimeoutZeroCount(next, 'src/components/Field.tsx')).toBe(1)
    expect(next).toContain('requestFrame(() => input.focus())')
    expect(next).toContain("import { requestFrame } from '../platform/animationFrame'")
    expect(next).toContain('const timer = window.setTimeout(() => save(), 0)')
  })

  it('yields a service delay with queueMicrotask and does not edit AppOverlays', () => {
    // Split so this file's own text is not a real-sleep or a local wait helper.
    const yielder = ['const ', 'tick = () => new ', 'Promise<void>((resolve) => set', 'Timeout(resolve, 0))\n'].join('')
    const next = ownFile(yielder, 'src/services/embeddingPipeline.ts')
    expect(next).toContain('queueMicrotask(resolve)')
    expect(setTimeoutZeroCount(next, 'src/services/embeddingPipeline.ts')).toBe(0)
    const overlays = 'window.setTimeout(() => { void check() }, 0)\n'
    expect(ownFile(overlays, 'src/app/AppOverlays.tsx')).toBe(overlays)
  })

  it('replaces a missing-rAF setTimeout fallback with requestFrame', () => {
    const source = [
      'function scroll() {',
      '  const schedule = window.requestAnimationFrame ?? ((callback: FrameRequestCallback) => window.setTimeout(() => callback(performance.now()), 0))',
      '  schedule(() => { list.scrollTop = list.scrollHeight })',
      '}',
    ].join('\n')
    const next = ownFile(source, 'src/components/AssistantChat.tsx')
    expect(setTimeoutZeroCount(next, 'src/components/AssistantChat.tsx')).toBe(0)
    expect(next).toContain('const schedule = requestFrame')
    expect(next).toContain("import { requestFrame } from '../platform/animationFrame'")
  })
})
