import { describe, expect, it } from 'vitest'
import { convertSource, dropAwaitAt, isProductionSource, thenCount } from './45-then-to-async.mjs'

const convert = (lines) => convertSource(lines.join('\n'), 'src/app/sample.ts').text

/** Runs converted source as a function body and returns the order of its log. */
async function order(source, ticks = 10) {
  const log = []
  const run = new Function('log', 'Promise', source)
  run(log, Promise)
  for (let tick = 0; tick < ticks; tick += 1) {
    log.push(`tick ${tick}`)
    await Promise.resolve()
  }
  return log
}

describe('then-to-async codemod', () => {
  it('counts a then that is not on a lazy import', () => {
    expect(thenCount("load().then(use)\nimport('./x').then((m) => m.x)\n", 'src/a.ts')).toBe(1)
    expect(isProductionSource('src/app/a.ts')).toBe(true)
    expect(isProductionSource('src/app/a.test.ts')).toBe(false)
    expect(isProductionSource('src/tests/a.ts')).toBe(false)
    expect(isProductionSource('scripts/a.mjs')).toBe(false)
  })

  it('turns a statement chain into a voided async arrow', () => {
    expect(convert([
      'function start() {',
      '  void load().then((value) => {',
      '    use(value)',
      '  }).catch(() => undefined)',
      '}',
    ])).toBe([
      'function start() {',
      '  void (async () => {',
      '    try {',
      '      const value = await load()',
      '      use(value)',
      '    } catch {',
      '      // ignored, as the replaced handler did',
      '    }',
      '  })()',
      '}',
    ].join('\n'))
  })

  it('makes a function whose only return is the chain async', () => {
    expect(convert([
      'export function read(id: string) {',
      '  return fetchItem(id).then((item) => item.name)',
      '}',
      'const size = (id: string) => fetchItem(id).then(measure).then((n) => n + 1)',
    ])).toBe([
      'export async function read(id: string) {',
      '  const item = await fetchItem(id)',
      '  return item.name',
      '}',
      'const size = async (id: string) => {',
      '  const n = await measure(await fetchItem(id))',
      '  return n + 1',
      '}',
    ].join('\n'))
  })

  it('keeps a two-handler then from sending the value handler throw to the error handler', () => {
    expect(convert([
      'function save() {',
      '  if (busy) return Promise.resolve(false)',
      '  return write().then((result) => result.ok, (error: unknown) => report(error))',
      '}',
    ])).toBe([
      'function save() {',
      '  if (busy) return Promise.resolve(false)',
      '  return (async () => {',
      '    const pending = write()',
      '    let result: Awaited<typeof pending>',
      '    try {',
      '      result = await pending',
      '    } catch (error: unknown) {',
      '      return report(error)',
      '    }',
      '    return result.ok',
      '  })()',
      '}',
    ].join('\n'))
  })

  it('parenthesizes an await of a loose expression and leaves what it cannot decide', () => {
    const next = convert([
      'const a = load().then((v) => v || fallback).then((w) => w.x)',
      'async function b() { return await load().then((v) => v.x) }',
      "const c = import('./lazy').then((m) => m.run())",
      'function d() { return load().then(() => { a() }).finally(() => cleanup()) }',
    ])
    expect(next).toContain('const w = await (v || fallback)')
    expect(next).toContain('return await load().then((v) => v.x)')
    expect(next).toContain("import('./lazy').then((m) => m.run())")
    expect(next).toContain('.finally(() => cleanup())')
  })

  it('runs an optional chain only when its receiver exists, and keeps a catch before the then on the receiver', () => {
    const next = convert([
      'function f() {',
      '  void store?.load().then((v) => use(v))',
      '  void read().catch(() => null).then((v) => show(v))',
      '}',
    ])
    expect(next).toContain('const pending = store?.load()\n  if (pending !== undefined) void (async () => {\n    const v = await pending')
    expect(next).toContain('const v = await read().catch(() => null)')
    expect(thenCount(next, 'src/app/sample.ts')).toBe(0)
  })

  it('awaits what a handler returns inside the try, so the catch still sees it reject', () => {
    const next = convert([
      'function queue(tail: Promise<void>) {',
      '  return tail.then(() => step()).catch((error: unknown) => report(error))',
      '}',
    ])
    expect(next).toContain('return await step()')
    expect(next).toContain('return report(error)')
    expect(dropAwaitAt('    return await (a || b)', 1, 12)).toBe('    return a || b')
  })

  it('runs each handler on the tick the then ran it on', async () => {
    const before = [
      'const p = Promise.resolve(1)',
      "void p.then((v) => { log.push('a' + v) })",
      "const q = p.then((v) => v + 1)",
      "void q.then((v) => { log.push('b' + v) })",
      "void Promise.reject(new Error('x')).then(() => log.push('no'), () => { log.push('c') })",
    ]
    const after = convert(before)
    expect(thenCount(after, 'src/app/sample.ts')).toBe(0)
    expect(await order(after.replaceAll(': unknown', ''))).toEqual(await order(before.join('\n')))
  })
})
