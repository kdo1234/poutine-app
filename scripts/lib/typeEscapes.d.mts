export type TypeEscapeName = 'prod-explicit-any' | 'double-cast' | 'non-null-assert' | 'preload-invoke-cast'
export declare const typeEscapeNames: readonly TypeEscapeName[]
export declare function typeEscapeCounts(source: string, rel: string): Record<TypeEscapeName, number>
