declare module 'js-yaml' {
  export function load(input: string): unknown
  export function dump(input: unknown, options?: {
    flowLevel?: number
    lineWidth?: number
    noRefs?: boolean
    quotingType?: '"' | "'"
    sortKeys?: boolean
  }): string
}
