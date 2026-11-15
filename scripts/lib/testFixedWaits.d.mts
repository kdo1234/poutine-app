export declare const defaultTestTimeoutMs: number
export declare function fixedTimeWaitSites(source: string, rel: string): { line: number; kind: "sleep" | "promise-timer" | "raised-timeout" | "swift-sleep" }[]
export declare function fixedTimeWaitCount(source: string, rel: string): number
