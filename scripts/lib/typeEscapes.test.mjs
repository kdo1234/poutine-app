import { describe, expect, it } from 'vitest'
import { typeEscapeCounts } from './typeEscapes.mjs'

const counts = (source, rel = 'src/a.ts') => typeEscapeCounts(source, rel)

describe('type escapes (W10b, CH12)', () => {
  it('counts each escape once and not its typed or unknown-only neighbour', () => {
    expect(counts('export const f = (x: any) => x')['prod-explicit-any']).toBe(1)
    expect(counts('/* eslint-disable @typescript-eslint/no-explicit-any */\nlet a: any[] = []; let b: Record<string, any> = {}')['prod-explicit-any']).toBe(2)
    expect(counts('export const f = (x: unknown) => x; // any reader')['prod-explicit-any']).toBe(0)
    expect(counts('const a = b as unknown as C; const d = (e as any) as F; const g = <H><unknown>i')['double-cast']).toBe(3)
    expect(counts('const a = b as unknown; const c = d as C')['double-cast']).toBe(0)
    expect(counts('const a = b!.c; const d = e!; const f = g !== h')['non-null-assert']).toBe(2)
    expect(counts("const a = await ipcRenderer.invoke('x') as A; const b = (invoke('y')) as B")['preload-invoke-cast']).toBe(2)
    expect(counts("const a: A = await ipcRenderer.invoke('x'); const b = send('y') as B")['preload-invoke-cast']).toBe(0)
  })

  it('reads TSX and leaves JavaScript and other files alone', () => {
    expect(counts('export const C = (p: any) => <div>{p.a!.b}</div>', 'src/C.tsx')).toEqual({ 'prod-explicit-any': 1, 'double-cast': 0, 'non-null-assert': 1, 'preload-invoke-cast': 0 })
    expect(counts('const a = b /** @type {any} */', 'scripts/a.mjs')['prod-explicit-any']).toBe(0)
    expect(counts('a: any', 'src/a.css')['prod-explicit-any']).toBe(0)
  })
})
