export function addedLinesOfDiff(diff: string): Set<number>
export interface RatchetRise { name: string; rel: string; from: number; to: number; lines: number[] }
export interface RatchetFileScan { name: string; applies: (rel: string) => boolean; lines: (text: string, rel: string) => number[] }
export const ratchetFileScans: RatchetFileScan[]
export function ratchetRises(rel: string, before: string, after: string, added?: Set<number>): RatchetRise[]
