export function filtersAreActive<T extends Record<string, unknown>>(filters: T, defaults: T) {
  return Object.keys(defaults).some((key) => filters[key] !== defaults[key])
}

export function arrayFilterChanged<T>(current: readonly T[], defaults: readonly T[]) {
  if (current.length !== defaults.length) return true
  return current.some((item, index) => item !== defaults[index])
}

export function objectSearchFiltersAreActive<T extends Record<string, unknown> & { kinds: readonly unknown[] }>(filters: T, defaults: T) {
  return arrayFilterChanged(filters.kinds, defaults.kinds) || filtersAreActive({ ...filters, kinds: defaults.kinds }, defaults)
}
