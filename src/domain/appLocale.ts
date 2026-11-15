/**
 * The one app locale (D4, L10N-4). Every displayed date, time and week rule is built from
 * `appLocale()`, never from the default locale: the copy is English, so the language is `en`,
 * the region comes from the OS, and the calendar and digits are pinned to Gregorian and Latin
 * while the UI is English. The OS clock and week settings ride along as Unicode extensions:
 * `-u-hc-h12|h23` (macOS "24-hour time", the iOS "j" skeleton) and `-u-fw-<day>` (macOS
 * AppleFirstWeekday, iOS Calendar.firstWeekday), which Chromium's Intl never reads itself.
 */
const CATALOG_LANGUAGE = 'en'

/**
 * What the OS says about the user's locale: Electron main sends it through the preload
 * (`app.getSystemLocale()` plus the macOS user defaults), iOS through PoutineVault
 * `getLocalePreferences` (`setSystemLocale`). `firstWeekday` is Calendar's 1 (Sunday) … 7.
 */
export type SystemLocale = { tag: string, hourCycle?: 'h12' | 'h23', firstWeekday?: number }

type LocaleSource = { poutine?: { systemLocale?: unknown }, navigator?: { language?: unknown } }

const weekdayKeys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

let nativeLocale: SystemLocale | undefined

/** iOS: the device's locale settings, read once from native before the first render. */
export function setSystemLocale(locale: unknown): void {
  nativeLocale = systemLocaleFrom(locale)
}

/** A `SystemLocale` from untrusted bridge data (unknown fields dropped), or undefined. */
function systemLocaleFrom(value: unknown): SystemLocale | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { tag, hourCycle, firstWeekday } = value as Record<string, unknown>
  if (typeof tag !== 'string') return undefined
  return {
    tag,
    ...(hourCycle === 'h12' || hourCycle === 'h23' ? { hourCycle } : {}),
    ...(typeof firstWeekday === 'number' && Number.isInteger(firstWeekday) && firstWeekday >= 1 && firstWeekday <= 7 ? { firstWeekday } : {}),
  }
}

/** The OS locale: the Mac's when the preload sent one, iOS's when native did, else the web view's. */
function systemLocale(): SystemLocale {
  const source = globalThis as LocaleSource
  const fromMain = systemLocaleFrom(source.poutine?.systemLocale)
  if (fromMain) return fromMain
  if (nativeLocale) return nativeLocale
  const fromView = source.navigator?.language
  return { tag: typeof fromView === 'string' ? fromView : '' }
}

/** The region subtag of a BCP 47 (or `en_GB`-style) tag, or '' when it has none or is invalid. */
function localeRegion(tag: string): string {
  try {
    return new Intl.Locale(tag.replace(/_/gu, '-')).region ?? ''
  } catch {
    // best-effort: an unrecognised locale tag has no region
    return ''
  }
}

/**
 * The app locale for the OS locale: `en`, the OS region, then the Unicode extensions in
 * canonical (alphabetical) order: Gregorian calendar, the OS first weekday and hour cycle when
 * it set them, Latin digits.
 */
function appLocaleFor(system: SystemLocale | string): string {
  const { tag, hourCycle, firstWeekday } = typeof system === 'string' ? { tag: system } as SystemLocale : system
  const region = localeRegion(tag)
  const userExtensions = [
    ...(firstWeekday ? [`fw-${weekdayKeys[firstWeekday - 1]}`] : []),
    ...(hourCycle ? [`hc-${hourCycle}`] : []),
  ]
  return `${CATALOG_LANGUAGE}${region ? `-${region}` : ''}-u-ca-gregory-${[...userExtensions, 'nu-latn'].join('-')}`
}

let cached: { source: string, locale: string } | undefined

/** The locale every displayed date is formatted with ("en-US-u-ca-gregory-nu-latn" on a US Mac). */
export function appLocale(): string {
  const system = systemLocale()
  const source = `${system.tag}|${system.hourCycle ?? ''}|${system.firstWeekday ?? ''}`
  if (cached?.source !== source) cached = { source, locale: appLocaleFor(system) }
  return cached.locale
}

type WeekInfoLocale = Intl.Locale & { getWeekInfo?: () => { firstDay: number }, weekInfo?: { firstDay: number } }

/** First day of the week as a `Date.getDay()` number (0 Sunday … 6 Saturday) for a locale tag. */
export function firstWeekdayFor(locale: string): number {
  // An explicit `-u-fw-` wins; engines that predate it in getWeekInfo ignore it there.
  const fw = /-u-(?:[a-z0-9]{2,8}-)*?fw-([a-z]{3})(?:-|$)/u.exec(locale.toLowerCase())?.[1]
  const fromExtension = weekdayKeys.indexOf(fw as typeof weekdayKeys[number])
  if (fromExtension >= 0) return fromExtension
  try {
    const info = new Intl.Locale(locale) as WeekInfoLocale
    const firstDay = info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay
    return typeof firstDay === 'number' ? firstDay % 7 : 0
  } catch {
    // best-effort: a locale with no week info starts the week on Sunday
    return 0
  }
}

let weekStartOverride: number | null = null

/** The user's Settings choice of first weekday (`Date.getDay()` number), or null to follow the locale (C4). */
export function setWeekStartOverride(day: number | null): void {
  weekStartOverride = day
}

/** First day of the app locale's week (C4 week rules; Sunday for en-US), unless Settings sets one. */
export function appFirstWeekday(): number {
  return weekStartOverride ?? firstWeekdayFor(appLocale())
}

let collator: { locale: string, compare: (left: string, right: string) => number } | undefined

/**
 * Display order for text (D6, L10N-12): the app locale's collation, numeric so "item9" precedes
 * "item10", base so case and accents do not change the order. Display order only: vault, storage,
 * id, path and timestamp order stay code-point order (`compareCodePoints`, PF15), and ranked
 * search keeps its rank order.
 */
export function compareText(left: string, right: string): number {
  const locale = appLocale()
  if (collator?.locale !== locale) {
    const intlCollator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' })
    collator = { locale, compare: (left, right) => intlCollator.compare(left, right) }
  }
  return collator.compare(left, right)
}

/**
 * A copy of `items` in display order by their text (D6): a UI list of at most one page re-sorts
 * here, after SQL paged it in its deterministic `NOCASE` order. Ties keep their input order.
 */
export function sortByText<T>(items: readonly T[], text: (item: T) => string): T[] {
  return items.map((item) => ({ item, text: text(item) }))
    .sort((left, right) => compareText(left.text, right.text))
    .map(({ item }) => item)
}

const numberFormats = new Map<string, Intl.NumberFormat>()

function numberFormat(options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${appLocale()}|${JSON.stringify(options)}`
  let format = numberFormats.get(key)
  if (!format) {
    format = new Intl.NumberFormat(appLocale(), options)
    numberFormats.set(key, format)
  }
  return format
}

/**
 * A displayed number in the app locale (D7, L10N-13). `fractionDigits` is an exact count of
 * decimals (the display `toFixed`); `{ max }` allows up to that many and drops trailing zeros.
 * `toFixed` is for non-display values only (wire, storage, model prompts).
 */
export function formatNumber(value: number, fractionDigits?: number | { max: number }): string {
  if (fractionDigits === undefined) return numberFormat({}).format(value)
  if (typeof fractionDigits === 'number') return numberFormat({ minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(value)
  return numberFormat({ maximumFractionDigits: fractionDigits.max }).format(value)
}

/**
 * A fraction (0.25) as a percent ("25%") in the app locale (D7); undefined reads as 0.
 * `rounding` 'intl' (default) shows exactly `fractionDigits` decimals. 'scaled' is the eval
 * display: it rounds with `Math.round` on the fraction scaled to `fractionDigits` decimals
 * of percent (so 0.955 is "95.5%"), then drops trailing zeros ("96%"). Eval status text
 * and logs written to eval JSON use 'scaled', so its output must not move.
 */
export function formatPercent(fraction: number | undefined, fractionDigits = 0, rounding: 'intl' | 'scaled' = 'intl'): string {
  const value = fraction ?? 0
  if (rounding === 'scaled') {
    const scale = 10 ** (fractionDigits + 2)
    return numberFormat({ style: 'percent', minimumFractionDigits: 0, maximumFractionDigits: fractionDigits }).format(Math.round(value * scale) / scale)
  }
  return numberFormat({ style: 'percent', minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }).format(value)
}

const byteUnits = [
  { label: 'bytes', size: 1, digits: 0 },
  { label: 'KB', size: 1e3, digits: 0 },
  { label: 'MB', size: 1e6, digits: 0 },
  { label: 'GB', size: 1e9, digits: 1 },
] as const

/**
 * The app's one size convention (D7): decimal units, as Finder reports them, so 1 KB is 1000
 * bytes and a cap written as 50 * 1_000_000 reads "50 MB". "512 bytes" (singular "1 byte"),
 * "48 KB", "148 MB", "1.5 GB", with the app locale's digits. `digits` overrides the decimals
 * (default: none below a gigabyte, one from there); a size above zero never shows as 0 MB.
 */
export function formatBytes(bytes: number, digits?: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0
  const step = [...byteUnits].reverse().find((entry) => safe >= entry.size) ?? byteUnits[0]
  const shown = digits ?? step.digits
  const rounded = Number((safe / step.size).toFixed(shown))
  const value = safe > 0 && rounded === 0 ? 10 ** -shown : rounded
  const label = step.size === 1 && value === 1 ? 'byte' : step.label
  return `${numberFormat({ minimumFractionDigits: 0, maximumFractionDigits: shown }).format(value)} ${label}`
}

/** A length of time given in milliseconds, in the app locale (D7): "42 sec", "5 min 3 sec", "1 hr 5 min"; a missing or negative length is "0 sec". `subMinuteDigits` keeps fraction digits under a minute: "4.3 sec". */
export function formatDuration(ms: number | undefined, subMinuteDigits?: number): string {
  const seconds = Number.isFinite(ms) ? Math.max(0, ms as number) / 1000 : 0
  if (subMinuteDigits !== undefined && seconds < 60) {
    const shown = Math.max(0, seconds)
    return numberFormat({ style: 'unit', unit: 'second', unitDisplay: 'short', minimumFractionDigits: subMinuteDigits, maximumFractionDigits: subMinuteDigits }).format(shown)
  }
  const total = Math.max(0, Math.round(seconds))
  const parts = [
    { unit: 'hour', value: Math.floor(total / 3600) },
    { unit: 'minute', value: Math.floor((total % 3600) / 60) },
    { unit: 'second', value: total % 60 },
  ].filter((part) => part.value > 0)
  const shown = total < 3600 ? parts : parts.filter((part) => part.unit !== 'second')
  if (shown.length === 0) shown.push({ unit: 'second', value: 0 })
  return shown.map((part) => numberFormat({ style: 'unit', unit: part.unit, unitDisplay: 'short' }).format(part.value)).join(' ')
}

const relativeFormats = new Map<string, Intl.RelativeTimeFormat>()

/**
 * How long ago `from` was at `now`, in the app locale (D7): "now", "5 minutes ago", "yesterday",
 * "3 days ago"; `compact` is the narrow style for tight chrome ("5m ago"). Both are epoch ms.
 */
export function formatRelative(from: number, now: number, compact = false): string {
  const style = compact ? 'narrow' : 'long'
  const key = `${appLocale()}|${style}`
  let format = relativeFormats.get(key)
  if (!format) {
    format = new Intl.RelativeTimeFormat(appLocale(), { numeric: 'auto', style })
    relativeFormats.set(key, format)
  }
  const seconds = (from - now) / 1000
  const magnitude = Math.abs(seconds)
  if (magnitude < 60) return format.format(0, 'second')
  if (magnitude < 3600) return format.format(Math.round(seconds / 60), 'minute')
  if (magnitude < 86_400) return format.format(Math.round(seconds / 3600), 'hour')
  return format.format(Math.round(seconds / 86_400), 'day')
}
