export const HANDLER_NAME: RegExp
export const MIN_BAG_ENTRIES: number
export const ALLOWED: Record<string, string>
export function countShellBags(source: string, fileName?: string): {
  bags: Array<{ line: number; names: string[] }>
  total: number
  setters: number
  actions: number
  allowed: number
}
