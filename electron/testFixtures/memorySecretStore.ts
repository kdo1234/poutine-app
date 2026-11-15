import type { SecretStore } from '../secretStore'

/** An in-memory SecretStore for tests; `values` exposes what was saved. */
export function memorySecretStore(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>()
  return {
    values,
    has: (name) => Promise.resolve(values.has(name)),
    get: (name) => Promise.resolve(values.get(name) ?? null),
    set: (name, value) => {
      values.set(name, value)
      return Promise.resolve()
    },
    delete: (name) => {
      values.delete(name)
      return Promise.resolve()
    },
    names: (prefix) => Promise.resolve([...values.keys()].filter((name) => name.startsWith(prefix))),
  }
}
