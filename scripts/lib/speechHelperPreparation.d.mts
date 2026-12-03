export const speechHelperPreparationTimeoutMs: number
export function builtSpeechHelper(root?: string, env?: NodeJS.ProcessEnv): { path: string | undefined; skipReason: string }
export function prepareSpeechHelper(binary: string, options?: { log?: (line: string) => void }): Promise<boolean>
