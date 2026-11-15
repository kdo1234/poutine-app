import { createContext, useContext } from 'react'

/** Why semantic results are unavailable (`semanticIndexNoticeLabel`), or null; provided by `AppShellChrome`. */
export const SemanticIndexNoticeContext = createContext<string | null>(null)

export function useSemanticIndexNotice(): string | null {
  return useContext(SemanticIndexNoticeContext)
}
