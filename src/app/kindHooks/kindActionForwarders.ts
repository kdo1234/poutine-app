import { objectKinds } from '../../domain/objectKindConfig'
import type { KindActions, LooseHooks } from './kindHooks'

/** `kindActions` before the shell has built it: each call reads the ref (through `read`, so no ref is passed during render), so a caller may be made earlier in the same render. */
export function makeKindActionForwarders(read: () => KindActions | null): KindActions
export function makeKindActionForwarders(read: () => LooseHooks | null): unknown {
  const kindHandler = (kind: string): ProxyHandler<object> => ({
    get: (_target, name) => (...args: unknown[]) => {
      const fn = read()?.[kind]?.[String(name)]
      if (typeof fn !== 'function') throw new Error(`kindActions.${kind}.${String(name)} is not bound`)
      const result: unknown = Reflect.apply(fn, undefined, args)
      return result
    },
  })
  return Object.fromEntries(objectKinds.map((kind) => [kind, new Proxy({}, kindHandler(kind))]))
}
