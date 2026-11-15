import { describe, expect, it } from 'vitest'
import { weakOnlyAssertionTests } from './weakAssertions.mjs'

const weak = (body, rel = 'src/a.test.ts') => weakOnlyAssertionTests(body, rel)

describe('weak-only-assertion-tests (TQ7)', () => {
  it('counts a test whose only checks are truthiness, a bare call check or an absence', () => {
    expect(weak("it('a', () => { expect(x).toBeTruthy() })")).toBe(1)
    expect(weak("test('a', async () => { expect(spy).toHaveBeenCalled(); expect(y).toBeDefined() })")).toBe(1)
    expect(weak("it('a', () => { expect(screen.queryByText('x')).not.toBeInTheDocument() })")).toBe(1)
    expect(weak("it('a', () => { expect(() => run()).not.toThrow() })")).toBe(1)
    expect(weak("it.each([1, 2])('a %s', (n) => { expect(screen.queryByText(n)).toBeNull() })")).toBe(1)
    expect(weak("it('a', () => { expect(root.querySelector('.x')).toBeFalsy() })")).toBe(1)
    expect(weak("it('a', async () => { await expect(load()).resolves.toBeTruthy() })")).toBe(1)
  })

  it('leaves a test with a positive check, no expect at all, or a skip', () => {
    expect(weak("it('a', () => { expect(x).not.toBeNull(); expect(x.name).toBe('n') })")).toBe(0)
    expect(weak("it('a', () => { expect(spy).toHaveBeenCalledWith(1) })")).toBe(0)
    expect(weak("it('a', () => { expect(parse('')).toBeNull(); expect(find(id)).toBeUndefined() })")).toBe(0)
    expect(weak("it('a', () => { expect(spy).toHaveBeenCalled(); assert.equal(a, 1) })")).toBe(0)
    expect(weak("it('a', async () => { await expectSaved(x) })")).toBe(0)
    expect(weak("it.todo('a', () => { expect(x).toBeTruthy() })")).toBe(0)
    expect(weak("it('a', () => { expect.assertions(1); expect(x).toEqual([1]) })")).toBe(0)
    expect(weak("it('a', () => { expect(x).toBeTruthy() })", 'src/a.css')).toBe(0)
  })

  it('reads TSX test files and counts each test once', () => {
    expect(weak("describe('d', () => {\n  it('a', () => { render(<A />); expect(screen.getByRole('button')).toBeTruthy() })\n  it('b', () => { expect(f()).toBe(1) })\n})", 'src/A.test.tsx')).toBe(1)
  })
})
