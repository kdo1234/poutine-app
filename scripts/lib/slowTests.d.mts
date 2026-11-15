export type SlowTestKind = 'chaos' | 'soak' | 'kill' | 'stress' | 'budget' | 'e2e' | 'capacity'
export const slowTestKinds: Record<SlowTestKind, string>
export const slowVitestFiles: { file: string; kind: SlowTestKind; serial?: boolean }[]
export const slowSwiftTests: { package: string; suite?: string; test?: string; kind: SlowTestKind; commitGateEnv?: Record<string, string> }[]
export const slowProject: string
export const benchProject: string
export const benchFiles: string[]
export const slowPoolFiles: string[]
export function slowTestsRequested(options?: { flag?: boolean; env?: Record<string, string | undefined> }): { slow: boolean; reason: string }
export function swiftSkipPattern(entry: { suite?: string; test?: string }): string
export function swiftSkipArgs(packageDir: string): string[]
export function swiftCommitGateEnv(packageDir: string): string[]
export function slowModeLine(selection: { slow: boolean; reason: string }): string
