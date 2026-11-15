export const treeCountCacheFile: string

export function treeCountSalt(input: { entry: string; extra: string }): string

export type TreeCountCache = {
  stats: { reused: number; counted: number }
  counts<T>(rel: string, text: string, count: () => T): T
  save(): void
}

export function openTreeCountCache(input: { file: string; salt: string }): TreeCountCache
