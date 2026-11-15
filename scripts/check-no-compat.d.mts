export interface NoCompatResult {
  problems: string[]
  total: number
}
export declare function evaluateNoCompat(root: string, allowlistFile: string): NoCompatResult
export declare function checkNoCompat(root: string, allowlistFile: string): string[]
