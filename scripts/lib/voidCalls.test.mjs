import { describe, expect, it } from 'vitest'
import { voidCallCount } from './voidCalls.mjs'

describe('void-calls', () => {
  it('counts a void call and not a type, a discarded name, or a bare then', () => {
    expect(voidCallCount('void work()', 'src/a.ts')).toBe(1)
    expect(voidCallCount('void work().then(() => {})', 'src/a.ts')).toBe(1)
    expect(voidCallCount('void (work())', 'src/a.ts')).toBe(1)
    expect(voidCallCount('void obj?.save()', 'src/a.tsx')).toBe(1)
    expect(voidCallCount('void import("./m.js")', 'src/a.ts')).toBe(1)
    expect(voidCallCount('import("./m.js").then((mod) => mod.go())', 'src/a.ts')).toBe(0)
    expect(voidCallCount('void unused', 'src/a.ts')).toBe(0)
    expect(voidCallCount('void 0', 'src/a.ts')).toBe(0)
    expect(voidCallCount('export function f(): void { return }', 'src/a.ts')).toBe(0)
    expect(voidCallCount('void work()', 'src/a.css')).toBe(0)
  })
})
