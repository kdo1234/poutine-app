export const REGISTRATION_FILE: string
export const ALLOWED: Record<string, string>
export interface HandlerLeak { file: string; line: number; symbol: string; id: string; where: 'prop' | 'key' }
export function findHandlerLeaks(files: { name: string; source: string }[], registrationFile?: string): HandlerLeak[]
export function scanSrc(): { leaks: HandlerLeak[]; handlers: number }
