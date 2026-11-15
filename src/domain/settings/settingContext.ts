import type { DeviceClass } from '../deviceClass'

/** What a computed default may depend on. Main passes the default (a Mac). */
export type SettingContext = { readonly deviceClass: DeviceClass }
export const defaultSettingContext: SettingContext = { deviceClass: 'mac' }
