import { createContext, useContext } from 'react'

export function createDomainContext<T>(name: string) {
  const Context = createContext<T | null>(null)
  function useDomain(): T {
    const value = useContext(Context)
    if (value === null) throw new Error(`${name} provider missing in component tree`)
    return value
  }
  return [Context.Provider, useDomain, Context] as const
}
