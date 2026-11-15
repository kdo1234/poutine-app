import type { GeneratedSettingValues } from '../settingTypes.generated'

/**
 * The value types of the custom settings (those read by a named parser). An interface, so the module
 * that owns a parser adds its key from its own layer with a `declare module` block (the domain may not
 * import app types): `declare module '../domain/settings/settingTypes' { interface CustomSettingValues { selectedModel: ModelConfig } }`.
 * `ipadPowerDim` is declared here: its parser is domain-pure and lives in settingRegistries.ts.
 */
export interface CustomSettingValues {
  readonly ipadPowerDim: { readonly enabled: boolean; readonly pauseWhileDrawingOrRecording: boolean }
}

export type SettingValues = Omit<GeneratedSettingValues, keyof CustomSettingValues> & CustomSettingValues
export type { SettingKey } from '../settingTypes.generated'
