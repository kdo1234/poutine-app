import { CapacitorException, ExceptionCode } from '@capacitor/core'
import { describe, expect, it } from 'vitest'
import { isUnimplementedPluginError, nativePluginErrorCode } from './nativePluginErrors'

const rejection = (message: string, code?: string) => Object.assign(new Error(message), code === undefined ? {} : { code })

describe('nativePluginErrorCode (W2-TS)', () => {
  it.each([
    ['a declared code', rejection('Keychain item not found', 'trust-store-missing'), 'trust-store-missing'],
    ['another plugin\'s code', rejection('Microphone access is denied.', 'permission-speech'), null],
    ['no code, whatever the message says', rejection('Keychain item not found'), null],
    ['a non-error value', 'trust-store-missing', null],
  ])('reads %s', (_name, error, expected) => {
    expect(nativePluginErrorCode('PoutineSecurity', error)).toBe(expected)
  })

  it('tells Capacitor\'s unimplemented-plugin rejection from a plugin\'s own failure', () => {
    expect(isUnimplementedPluginError(new CapacitorException('"PoutineVault" plugin is not implemented on ios', ExceptionCode.Unimplemented))).toBe(true)
    expect(isUnimplementedPluginError(rejection('not implemented', 'failed'))).toBe(false)
  })
})
