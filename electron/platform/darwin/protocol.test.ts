import { expect, it } from 'vitest'
import { macRegisterProtocol } from './protocol'

it('does not register poutine:// for a temporary Mac profile', () => {
  const schemes: string[] = []
  const registered = macRegisterProtocol({
    setAsDefaultProtocolClient: (scheme) => { schemes.push(scheme); return true },
  }, { isTemporary: true })
  expect(registered).toBe(false)
  expect(schemes).toEqual([])
})
