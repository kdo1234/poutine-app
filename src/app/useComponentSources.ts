/**
 * State behind Settings -> Components -> Download sources (ComponentSourcesSettings):
 * each row's draft (Default or a custom URL, a new token), Save, Test source and
 * "Fill from Artifactory…". Tokens are write-only: the renderer sends a new one and
 * only ever reads back whether one is saved and for which origin.
 */
import { useCallback, useEffect, useState } from 'react'
import { artifactorySources, type ArtifactoryKeys } from '../domain/artifactorySources'
import { componentsActionMessage, type ComponentSourceEcosystem, type ComponentSourceRow, type ComponentSourcesStatus, type ComponentSourceTestResult } from '../platform/componentPlatformTypes'
import { platformApi, platformMethod } from '../platform/platformApi'
import { watchComponentStatus } from './componentStatusWatch'
import { errorMessage } from '../domain/errors.ts'

export type ComponentSourceDraft = { custom: boolean; url: string; token: string }

const draftOf = (row: ComponentSourceRow): ComponentSourceDraft => ({ custom: Boolean(row.url), url: row.url ?? '', token: '' })

/** Null when this host's bridge omits the method. A partial object must not throw in the shell. */
function localInferenceCall<K extends 'componentSourcesStatus' | 'componentSourceSave' | 'componentSourceTest'>(name: K) {
  const method = platformMethod(name)
  return typeof method === 'function' ? method : null
}

type RowMessage = { text: string; error: boolean }

export function useComponentSources() {
  const [status, setStatus] = useState<ComponentSourcesStatus | null>(null)
  const [drafts, setDrafts] = useState<Partial<Record<ComponentSourceEcosystem, ComponentSourceDraft>>>({})
  const [messages, setMessages] = useState<Partial<Record<ComponentSourceEcosystem, RowMessage>>>({})
  const [testing, setTesting] = useState<ComponentSourceEcosystem | null>(null)

  const apply = useCallback((next: ComponentSourcesStatus | undefined) => {
    if (!next) return
    setStatus(next)
    setDrafts(Object.fromEntries(next.rows.map((row) => [row.ecosystem, draftOf(row)])))
  }, [])

  const load = useCallback(async () => {
    const read = localInferenceCall('componentSourcesStatus')
    if (read) apply(await read())
  }, [apply])

  useEffect(() => {
    const read = localInferenceCall('componentSourcesStatus')
    if (!read) return undefined
    return watchComponentStatus(read, apply)
  }, [apply])

  const setMessage = (ecosystem: ComponentSourceEcosystem, message: RowMessage | null) =>
    setMessages((current) => ({ ...current, [ecosystem]: message ?? undefined }))

  const patch = (ecosystem: ComponentSourceEcosystem, change: Partial<ComponentSourceDraft>) => {
    setDrafts((current) => ({ ...current, [ecosystem]: { ...(current[ecosystem] ?? { custom: false, url: '', token: '' }), ...change } }))
    setMessage(ecosystem, null)
  }

  const saveDraft = async (ecosystem: ComponentSourceEcosystem, draft: ComponentSourceDraft, clearToken = false) => {
    const saveSource = localInferenceCall('componentSourceSave')
    if (!saveSource) return false
    const result = await saveSource({
      ecosystem,
      url: draft.custom && draft.url.trim() ? draft.url.trim() : null,
      ...(clearToken ? { token: '' } : draft.token ? { token: draft.token } : {}),
    })
    if (!result) return false
    setMessage(ecosystem, result.ok ? { text: 'Saved.', error: false } : { text: componentsActionMessage(result), error: true })
    if (result.ok) await load()
    return result.ok
  }

  const save = (ecosystem: ComponentSourceEcosystem) => {
    const draft = drafts[ecosystem]
    return draft ? saveDraft(ecosystem, draft) : Promise.resolve(false)
  }

  const test = async (ecosystem: ComponentSourceEcosystem) => {
    setTesting(ecosystem)
    try {
      const testSource = localInferenceCall('componentSourceTest')
      const result: ComponentSourceTestResult | undefined = testSource ? await testSource(ecosystem) : undefined
      if (result) setMessage(ecosystem, { text: `${result.host ? `${result.host}: ` : ''}${result.message}`, error: !result.ok })
    } finally {
      setTesting(null)
    }
  }

  /** Fills and saves every source a repository key was given for; returns an error to show, or ''. */
  const fillFromArtifactory = async (base: string, keys: ArtifactoryKeys): Promise<string> => {
    let fills: ReturnType<typeof artifactorySources>
    try {
      fills = artifactorySources(base, keys)
    } catch (error) {
      return errorMessage(error)
    }
    if (!fills.length) return 'Enter at least one repository key.'
    for (const fill of fills) {
      const current = drafts[fill.ecosystem]
      const draft = { custom: true, url: fill.url || current?.url || '', token: '' }
      patch(fill.ecosystem, draft)
      await saveDraft(fill.ecosystem, draft)
    }
    return ''
  }

  return {
    status,
    available: 'componentSourcesStatus' in (platformApi() ?? {}),
    canTest: 'componentSourceTest' in (platformApi() ?? {}),
    drafts,
    messages,
    testing,
    patch,
    save,
    /** Clears the saved token and keeps the saved URL. */
    removeToken: (ecosystem: ComponentSourceEcosystem) => {
      const row = status?.rows.find((candidate) => candidate.ecosystem === ecosystem)
      return row ? saveDraft(ecosystem, draftOf(row), true) : Promise.resolve(false)
    },
    test,
    fillFromArtifactory,
  }
}
