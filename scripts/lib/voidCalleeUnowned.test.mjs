import { describe, expect, it } from 'vitest'
import { voidCalleeUnownedCount } from './voidCalleeUnowned.mjs'

/**
 * @param {string} source
 * @param {string} [rel]
 */
function count(source, rel = 'src/a.ts') {
  return voidCalleeUnownedCount(source, rel)
}

describe('void-callee-unowned', () => {
  it('sees through a non-null mark and a type assertion on the callee', () => {
    expect(count('async function work() { await go() }\nvoid (<() => Promise<void>>work)()')).toBe(1)
    expect(count('async function work() { await go() }\nvoid (work!)()')).toBe(1)
  })

  it('counts a same-file async callee that does not catch, and not one that does, and not a sync callee', () => {
    expect(count('async function work() { try { await go() } catch (error) { log(error) } }\nvoid work()')).toBe(0)
    expect(count('async function work() { await go() }\nvoid work()')).toBe(1)
    expect(count('function work() { return 1 }\nvoid work()')).toBe(0)
  })

  it('ignores an import, a catching arrow, a promise return that catches, and a sync shadow', () => {
    expect(count("import { work } from './x'\nvoid work()")).toBe(0)
    expect(count('const work = async () => { await go() }\nvoid work()')).toBe(1)
    expect(count('const work = async () => { await go().catch((error) => log(error)) }\nvoid work()')).toBe(0)
    expect(count('function work(): Promise<void> { try { return go() } catch { return Promise.resolve() } }\nvoid work()')).toBe(0)
    expect(count('async function work() { await go() }\nfunction outer() {\n  function work() { return 1 }\n  void work()\n}\nvoid work()')).toBe(1)
  })

  it('counts an unowned promise return and an inline async callee, not a member call or try/finally', () => {
    expect(count('function work() { return Promise.resolve(1) }\nvoid work()')).toBe(1)
    expect(count('const work: () => Promise<void> = () => go()\nvoid work()')).toBe(1)
    expect(count('void (async () => { await go() })()')).toBe(1)
    expect(count('void (async () => { try { await go() } catch (error) { log(error) } })()')).toBe(0)
    expect(count('const obj = { async save() { await go() } }\nvoid obj.save()')).toBe(0)
    expect(count('async function work() { try { await go() } finally { done() } }\nvoid work()')).toBe(1)
    expect(count('async function work() {\n  const inner = () => { try { go() } catch (error) { log(error) } }\n  await go()\n}\nvoid work()')).toBe(1)
    expect(count('function work() { return inner() }\nasync function inner() { await go() }\nvoid work()')).toBe(1)
    expect(count('void work()', 'src/a.css')).toBe(0)
  })
})
