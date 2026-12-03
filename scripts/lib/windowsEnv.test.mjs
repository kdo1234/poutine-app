import { afterEach, describe, expect, it } from 'vitest'
import { windowsEnv } from './windowsEnv.mjs'

const name = 'POUTINE_WINDOWS_ENV_PROBE'

afterEach(() => { delete process.env[name] })

describe('windowsEnv', () => {
  it('reads a variable whatever case its name was set in', () => {
    process.env[name] = 'value'
    expect(windowsEnv(name.toLowerCase())).toBe('value')
    expect(windowsEnv(name)).toBe('value')
  })

  it('is undefined for a variable that is not set', () => {
    expect(windowsEnv('POUTINE_WINDOWS_ENV_NOT_SET')).toBeUndefined()
  })
})
