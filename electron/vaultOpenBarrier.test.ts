import { describe, expect, it } from 'vitest'
import { createVaultOpenBarrier } from './vaultOpenBarrier'

async function isSettled(promise: Promise<void>) {
  let settled = false
  void promise.then(() => { settled = true })
  for (let tick = 0; tick < 5; tick += 1) await Promise.resolve()
  return settled
}

describe('createVaultOpenBarrier', () => {
  it('holds a vault catch-up until every vault-open sequence of that vault that started has ended', async () => {
    const barrier = createVaultOpenBarrier()
    expect(await isSettled(barrier.settled('/vault'))).toBe(true)
    const endFirst = barrier.begin('/vault')
    const endSecond = barrier.begin('/vault')
    const waiting = barrier.settled('/vault')
    // Another vault is not held.
    expect(await isSettled(barrier.settled('/other'))).toBe(true)
    endSecond()
    expect(await isSettled(waiting)).toBe(false)
    endFirst()
    expect(await isSettled(waiting)).toBe(true)
    expect(await isSettled(barrier.settled('/vault'))).toBe(true)
  })

  it('holds a catch-up that spells a Windows vault with the other separator (PORT-1)', async () => {
    const barrier = createVaultOpenBarrier()
    const end = barrier.begin('C:\\Vaults\\Home')
    const waiting = barrier.settled('C:/Vaults/Home')
    expect(await isSettled(waiting)).toBe(false)
    end()
    expect(await isSettled(waiting)).toBe(true)
  })

  it('does not hold a catch-up for a sequence that starts after it asked', async () => {
    const barrier = createVaultOpenBarrier()
    const waiting = barrier.settled('/vault')
    barrier.begin('/vault')
    expect(await isSettled(waiting)).toBe(true)
  })
})
