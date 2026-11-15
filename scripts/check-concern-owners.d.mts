export interface ConcernOwnerOptions {
  root: string
  allowlist: string
  policy: string
  write: boolean
  measure: boolean
}

export declare function parseConcernArgs(argv: string[]): ConcernOwnerOptions
export declare function runConcernOwners(options: ConcernOwnerOptions): number
export declare function isEmptyCatch(text: string): boolean
export declare const concernChecks: ReadonlyArray<{
  id: string
  count: (text: string, rel?: string) => number
  occurrences?: (text: string) => string[]
}>
export declare function swallowedCatchSites(root: string): Array<{ rel: string; line: number; statement: string }>
