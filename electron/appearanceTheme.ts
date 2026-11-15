/**
 * SM4: the app theme reaches native UI. `nativeTheme.themeSource` follows the Poutine theme
 * setting, so native menus, dialogs, the browser panel's pages (`prefers-color-scheme`) and the
 * window background all match the app instead of the OS appearance.
 */
import { settingFromRaw } from '../src/domain/settings/readSetting'

export type ThemeSource = 'system' | 'light' | 'dark'

/** The `nativeTheme.themeSource` for a stored theme preference (anything else is the system). */
export function themeSourceForPreference(preference: unknown): ThemeSource {
  return settingFromRaw('theme', preference)
}

/** The window background behind the first paint: `--bg` of the resolved theme (src/index.css). */
export function windowBackgroundColor(dark: boolean): string {
  return dark ? '#17130f' : '#fbf8f1'
}

type NativeThemeLike = { themeSource: ThemeSource, shouldUseDarkColors: boolean }
type ThemedWindow = { isDestroyed(): boolean, setBackgroundColor(color: string): void }

/** Applies a theme preference to native UI and repaints every window's background. */
export function applyAppearanceTheme(nativeTheme: NativeThemeLike, preference: unknown, windows: ThemedWindow[]): void {
  const source = themeSourceForPreference(preference)
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source
  repaintWindowBackgrounds(nativeTheme, windows)
}

/** Sets every live window's background to the resolved theme (after an OS appearance change too). */
export function repaintWindowBackgrounds(nativeTheme: NativeThemeLike, windows: ThemedWindow[]): void {
  const color = windowBackgroundColor(nativeTheme.shouldUseDarkColors)
  for (const win of windows) if (!win.isDestroyed()) win.setBackgroundColor(color)
}
