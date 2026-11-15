import { describe, expect, it } from 'vitest'
import { serialByKey, serialChain } from './keyedSerial'

/** The two queues as one shape: `run(step)` on one chain, keyed or not. */
const queues = [
  ['serialChain', () => { const chain = serialChain(); return { run: chain.run, settled: chain.settled } }],
  ['serialByKey', () => { const chains = serialByKey<number>(); return { run: <T>(step: () => Promise<T> | T) => chains.run(1, step), settled: () => chains.settled(1) } }],
] as const

function gate() {
  let release: () => void = () => {}
  const opened = new Promise<void>((resolve) => { release = resolve })
  return { opened, release }
}

describe.each(queues)('%s', (_name, make) => {
  it('starts a step only after the step before it settled, in the order they were queued', async () => {
    const queue = make()
    const order: string[] = []
    const first = gate()
    const one = queue.run(async () => { order.push('1 start'); await first.opened; order.push('1 end') })
    const two = queue.run(() => { order.push('2') })
    const three = queue.run(async () => { order.push('3') })
    await Promise.resolve()
    await Promise.resolve()
    expect(order).toEqual(['1 start'])
    first.release()
    await Promise.all([one, two, three])
    expect(order).toEqual(['1 start', '1 end', '2', '3'])
  })

  it('gives a rejected step to its caller and still runs the next one', async () => {
    const queue = make()
    const failed = queue.run(() => Promise.reject(new Error('no')))
    const thrown = queue.run(() => { throw new Error('sync') })
    const next = queue.run(() => 2)
    await expect(failed).rejects.toThrow('no')
    await expect(thrown).rejects.toThrow('sync')
    await expect(next).resolves.toBe(2)
  })

  it('settled waits for every step queued so far and never rejects', async () => {
    const queue = make()
    const first = gate()
    let done = false
    void queue.run(async () => { await first.opened; done = true })
    queue.run(() => Promise.reject(new Error('no'))).catch(() => undefined)
    const settled = queue.settled()
    first.release()
    await expect(settled).resolves.toBeUndefined()
    expect(done).toBe(true)
  })
})

describe('serialChain', () => {
  it('tells onFailure of each rejected step, which its caller also sees, before the next step runs', async () => {
    const seen: string[] = []
    const chain = serialChain({ onFailure: (error) => { seen.push(`failure ${(error as Error).message}`) } })
    const failed = chain.run(() => Promise.reject(new Error('no')))
    const next = chain.run(() => { seen.push('next') })
    await expect(failed).rejects.toThrow('no')
    await next
    expect(seen).toEqual(['failure no', 'next'])
  })
})

describe('serialByKey', () => {
  it('runs one key in order and lets a different key proceed', async () => {
    const chains = serialByKey()
    const order: string[] = []
    const first = gate()
    const a1 = chains.run('a', async () => { order.push('a1'); await first.opened; order.push('a2') })
    const a3 = chains.run('a', () => { order.push('a3') })
    const other = chains.run('b', () => { order.push('b') })
    await other
    expect(order).toEqual(['a1', 'b'])
    first.release()
    await a1
    await a3
    expect(order).toEqual(['a1', 'b', 'a2', 'a3'])
  })

  it('drops a key once its chain settled, so an idle key holds nothing', async () => {
    const chains = serialByKey<number>()
    const first = chains.run(7, () => Promise.reject(new Error('no')))
    const second = chains.run(7, () => 2)
    await expect(first).rejects.toThrow('no')
    await expect(second).resolves.toBe(2)
    await chains.drain()
    expect(chains.size()).toBe(0)
  })
})
