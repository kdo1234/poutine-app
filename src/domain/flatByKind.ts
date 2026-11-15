/** A per-kind map as flat members (`records.task` as `taskRecords`), for the narrow contexts that keep their names. */
export type FlatByKind<M, S extends string> = { readonly [K in keyof M & string as `${K}${S}`]: M[K] }

export function flatByKind<M extends Readonly<Record<string, unknown>>, S extends string>(map: M, suffix: S): FlatByKind<M, S>
export function flatByKind(map: Readonly<Record<string, unknown>>, suffix: string): unknown {
  return Object.fromEntries(Object.entries(map).map(([kind, value]) => [`${kind}${suffix}`, value]))
}
