import { useCallback, useEffect, useState } from 'react'
import { deviceStorage, deviceStorageKeys } from '../services/deviceStore'

function readProjectTreeCollapsed(): Record<string, string[]> {
  const storage = deviceStorage()
  if (!storage) return {}
  try {
    const parsed = JSON.parse(storage.getItem(deviceStorageKeys.projectTreeCollapsed.name) ?? '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const stored: Record<string, string[]> = {}
    for (const [vaultId, ids] of Object.entries(parsed)) {
      if (!Array.isArray(ids)) continue
      stored[vaultId] = ids.filter((id): id is string => typeof id === 'string')
    }
    return stored
  } catch {
    // best-effort: a stored collapse map that does not parse starts open
    return {}
  }
}

/** Collapsed project-tree rows, persisted per vault. `useState` is first. */
export function useProjectTreeCollapsed(vaultId: string) {
  const [stored, setStored] = useState<Record<string, string[]>>(readProjectTreeCollapsed)
  useEffect(() => {
    deviceStorage()?.setItem(deviceStorageKeys.projectTreeCollapsed.name, JSON.stringify(stored))
  }, [stored])
  const projectTreeCollapsed = new Set(stored[vaultId] ?? [])
  const toggleProjectTreeCollapsed = useCallback((id: string) => {
    setStored((current) => {
      const ids = new Set(current[vaultId] ?? [])
      if (ids.has(id)) ids.delete(id)
      else ids.add(id)
      return { ...current, [vaultId]: [...ids] }
    })
  }, [vaultId])
  return { projectTreeCollapsed, toggleProjectTreeCollapsed }
}
