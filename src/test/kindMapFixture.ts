import { objectKinds } from '../domain/objectKindConfig'
import type { ObjectKind } from '../domain/types'

/**
 * A whole per-kind map for a test: `make(kind)` for every kind, `overrides` over it. For a bag typed by a
 * shared map (`kindMapFixture<RecordsById>(() => new Map(), { paper: papers })`): a fixture that names one kind
 * would replace the whole member.
 */
export function kindMapFixture<M extends Readonly<Record<ObjectKind, unknown>>>(make: (kind: ObjectKind) => M[ObjectKind], overrides?: Partial<M>): M
export function kindMapFixture(make: (kind: ObjectKind) => unknown, overrides: Readonly<Record<string, unknown>> = {}): unknown {
  return { ...Object.fromEntries(objectKinds.map((kind) => [kind, make(kind)])), ...overrides }
}
