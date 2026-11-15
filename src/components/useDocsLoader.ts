import { useEffect, useState } from 'react'
import { fetchWithTimeout } from '../domain/fetchTimeout'

export type LoadedDocs = { userGuide: string; technicalGuide: string }

/** The guides compiled into the bundle, as a lazy chunk so they are not in the startup chunk. */
async function fallbackDocs(): Promise<LoadedDocs> {
  const [userGuide, technicalGuide] = await Promise.all([
    import('../../docs/user-guide.md?raw'),
    import('../../docs/technical-guide.md?raw'),
  ])
  return { userGuide: userGuide.default, technicalGuide: technicalGuide.default }
}

async function fetchBundledDoc(path: string) {
  const response = await fetchWithTimeout(fetch, path)
  if (!response.ok) throw new Error(`Unable to load bundled documentation: ${path}`)
  return response.text()
}

export async function loadBundledDocs(): Promise<LoadedDocs> {
  const hostDocs = await window.poutine?.readDocs?.()
  if (hostDocs) return hostDocs
  try {
    const [userGuide, technicalGuide] = await Promise.all([
      fetchBundledDoc('/docs/user-guide.md'),
      fetchBundledDoc('/docs/technical-guide.md'),
    ])
    return { userGuide, technicalGuide }
  } catch {
    return fallbackDocs()
  }
}

export function useDocsLoader() {
  const [docs, setDocs] = useState({
    userGuide: 'Loading user guide…',
    technicalGuide: 'Loading technical guide…',
  })
  const [activeDoc, setActiveDoc] = useState<'user' | 'technical'>('user')
  const [docSearch, setDocSearch] = useState('')

  useEffect(() => {
    let disposed = false
    async function loadDocs() {
      const nextDocs = await loadBundledDocs()
      if (!disposed) setDocs(nextDocs)
    }
    void loadDocs()
    return () => {
      disposed = true
    }
  }, [])

  return { docs, activeDoc, setActiveDoc, docSearch, setDocSearch }
}
