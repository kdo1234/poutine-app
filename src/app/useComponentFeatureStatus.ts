import { useEffect, useState } from 'react'
import type { ComponentFeature, ComponentFeatureStatus } from '../platform/componentPlatformTypes'
import { platformApi } from '../platform/platformApi'
import { decodeJsonOrThrow } from '../domain/jsonDecode'
import { watchComponentStatus } from './componentStatusWatch'
import { isRecord } from '../domain/unknownText'

/** The string field each feature kind carries (null: none). */
const featureField: Record<ComponentFeature['kind'], string | null> = { 'mlx-chat': 'model', transcript: 'backend', 'agent-runtime': null }

function isComponentFeature(value: unknown): value is ComponentFeature {
  if (!isRecord(value) || typeof value.kind !== 'string' || !Object.hasOwn(featureField, value.kind)) return false
  const field = featureField[value.kind as ComponentFeature['kind']]
  return field === null || typeof value[field] === 'string'
}

/** What `feature` still needs from Settings -> Components, re-read on every component change; null off desktop. */
export function useComponentFeatureStatus(feature: ComponentFeature): ComponentFeatureStatus | null {
  const [status, setStatus] = useState<ComponentFeatureStatus | null>(null)
  const key = JSON.stringify(feature)
  useEffect(() => {
    const bridge = platformApi()
    if (!bridge?.componentFeatureStatus) return undefined
    const wanted = decodeJsonOrThrow(key, isComponentFeature)
    return watchComponentStatus(() => bridge.componentFeatureStatus?.(wanted), setStatus, bridge.onComponentsChanged?.bind(bridge))
  }, [key])
  return status
}
