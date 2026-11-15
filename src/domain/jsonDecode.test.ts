import { describe, expect, it } from 'vitest'
import { decodeJson, decodeJsonOrThrow, decodeJsonRecord, isArrayOf, isNumber, isOneOf, isOptional, isPartialRecord, isShape, isString, isStringArray, isTaggedRecord } from './jsonDecode'

describe('decodeJson', () => {
  it('returns a record the guard accepts', () => {
    expect(decodeJsonRecord('{"error":"no"}')).toEqual({ ok: true, value: { error: 'no' } })
  })

  it('refuses a broken body and a value of the wrong shape', () => {
    expect(decodeJsonRecord('{"error"')).toEqual({ ok: false, reason: 'invalid-json', cause: expect.any(SyntaxError) })
    expect(decodeJsonRecord('[1]')).toEqual({ ok: false, reason: 'invalid-shape' })
    expect(decodeJson('{"n":1}', (value): value is { n: number } => (
      typeof value === 'object' && value !== null && 'n' in value && typeof (value as { n: unknown }).n === 'number'
    ))).toEqual({ ok: true, value: { n: 1 } })
  })
})

describe('decodeJsonOrThrow and the guard builders', () => {
  const isPoint = isShape<{ name: string; x: number; tag?: 'a' | 'b' }>({ name: isString, x: isNumber, tag: isOptional(isOneOf('a', 'b')) })

  it('returns the value a guard accepts and throws SyntaxError or TypeError otherwise', () => {
    expect(decodeJsonOrThrow('{"name":"p","x":1}', isPoint)).toEqual({ name: 'p', x: 1 })
    expect(() => decodeJsonOrThrow('{nope', isPoint)).toThrow(SyntaxError)
    expect(() => decodeJsonOrThrow('{nope', isPoint)).toThrow(expect.objectContaining({ cause: expect.any(SyntaxError) }))
    expect(() => decodeJsonOrThrow('{"name":"p","x":"1"}', isPoint)).toThrow(TypeError)
    expect(() => decodeJsonOrThrow('{"name":"p","x":1,"tag":"c"}', isPoint)).toThrow(TypeError)
  })

  it.each<[string, (value: unknown) => boolean, string, string]>([
    ['isStringArray', isStringArray, '["a","b"]', '["a",1]'],
    ['isArrayOf number', isArrayOf(isNumber), '[1,2]', '[1,"2"]'],
    ['isPartialRecord', isPartialRecord<{ a: string }>, '{"b":1}', '[1]'],
    ['isTaggedRecord', isTaggedRecord<{ type: string }>, '{"type":"x"}', '{"type":3}'],
  ])('%s accepts a good body and refuses a bad one', (_name, guard, good, bad) => {
    const check = (value: unknown): value is unknown => guard(value)
    expect(decodeJson(good, check).ok).toBe(true)
    expect(decodeJson(bad, check)).toEqual({ ok: false, reason: 'invalid-shape' })
  })
})
