export const mergeEntry: string
export const engineHashesPath: string
export const policySnapshotPath: string
export const snapshotFiles: string[]
export function importClosure(root: string, entry?: string): string[]
export function moduleEngineText(file: string, text: string): string
export function engineHashes(root: string): Record<string, string>
export function snapshotTrailerProblem(changedFiles: string[], message: string, trailers: string): string | null
