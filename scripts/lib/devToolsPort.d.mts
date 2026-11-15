export function devToolsPortFromLine(line: string): number | null
export function waitForDevToolsPort(stream: NodeJS.ReadableStream, options: { timeoutMs: number }): Promise<number>
