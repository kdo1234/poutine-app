import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { subscribeComponentRowRequests } from '../app/componentRowLinks'
import { initPlatformApi } from '../platform/platformApi'
import type { PlatformApi } from '../platform/platformApiTypes'
import type { AgentRuntimeStatus } from '../platform/agentPlatformTypes'
import type { ComponentFeatureStatus } from '../platform/componentPlatformTypes'
import { AgentRuntimeSettings } from './AgentRuntimeSettings'
import { testPlatformApi } from '../test/testPlatformApi'

const base: AgentRuntimeStatus = {
  state: 'not-installed',
  pythonVersion: '3.13.15',
  packages: ['numpy==2.5.3', 'pandas==3.0.6'],
  helperAvailable: true,
}
const missing: ComponentFeatureStatus = { state: 'not-installed', missing: ['Python runtime'], missingIds: ['python-runtime'], downloadBytes: 70_730_740, externalMissing: [] }

function installPlatform(runtime: AgentRuntimeStatus, feature: ComponentFeatureStatus) {
  const listeners = new Set<() => void>()
  let current = { runtime, feature }
  const api: PlatformApi = testPlatformApi({
    agentRuntimeStatus: vi.fn(async () => current.runtime),
    componentFeatureStatus: vi.fn(async () => current.feature),
    onComponentsChanged: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  })
  initPlatformApi(api)
  return {
    api,
    change: async (next: Partial<typeof current>) => {
      current = { ...current, ...next }
      await act(async () => listeners.forEach((listener) => listener()))
    },
    emit: () => act(async () => listeners.forEach((listener) => listener())),
  }
}

afterEach(() => {
  initPlatformApi(null as never)
})

describe('AgentRuntimeSettings', () => {
  it('renders nothing without the desktop agent bridge', () => {
    initPlatformApi({} as PlatformApi)
    const { container } = render(<AgentRuntimeSettings />)
    expect(container).toBeEmptyDOMElement()
  })

  it('says what is missing and opens the Python runtime row in Settings → Components', async () => {
    installPlatform(base, missing)
    render(<AgentRuntimeSettings />)
    expect(await screen.findByText('Not installed: needs Python runtime (71 MB).')).toBeInTheDocument()
    const opened: string[][] = []
    const unsubscribe = subscribeComponentRowRequests((ids) => opened.push(ids))
    fireEvent.click(screen.getByRole('button', { name: 'Install…' }))
    unsubscribe()
    expect(opened).toEqual([['python-runtime']])
    expect(screen.queryByRole('button', { name: /Remove/ })).not.toBeInTheDocument()
  })

  it('keeps the newer runtime when an older status read finishes later', async () => {
    const { api, change, emit } = installPlatform(base, missing)
    render(<AgentRuntimeSettings />)
    await screen.findByRole('button', { name: 'Install…' })
    let releaseOld: (status: AgentRuntimeStatus) => void = () => undefined
    const readStatus = api.agentRuntimeStatus
    if (!readStatus) throw new Error('agent runtime status is missing')
    vi.mocked(readStatus).mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve }))
    await emit()
    await change({
      runtime: { ...base, state: 'installed' },
      feature: { ...missing, state: 'installed', missing: [], missingIds: [], downloadBytes: 0 },
    })
    expect(await screen.findByText('Python 3.13.15 is installed with 2 packages.')).toBeInTheDocument()
    await act(async () => { releaseOld({ ...base, state: 'installed', pythonVersion: '3.12.0', packages: ['numpy==1'] }) })
    expect(screen.getByText('Python 3.13.15 is installed with 2 packages.')).toBeInTheDocument()
    expect(screen.queryByText(/3\.12\.0/)).not.toBeInTheDocument()
  })

  it('follows the install in Components and then reports the installed runtime', async () => {
    const { change } = installPlatform(base, missing)
    render(<AgentRuntimeSettings />)
    await screen.findByRole('button', { name: 'Install…' })
    await change({ feature: { ...missing, state: 'installing', progress: { label: 'Python runtime', receivedBytes: 35_000_000, totalBytes: 70_730_740 } } })
    expect(screen.getByText('Installing Python runtime: 35 MB of 71 MB…')).toBeInTheDocument()
    await change({ runtime: { ...base, state: 'installed' }, feature: { ...missing, state: 'installed', missing: [], missingIds: [], downloadBytes: 0 } })
    expect(screen.getByText('Python 3.13.15 is installed with 2 packages.')).toBeInTheDocument()
  })

  it('shows a failed install and keeps Install… offered', async () => {
    installPlatform(base, { ...missing, error: { code: 'checksum', message: 'numpy failed checksum verification.' } })
    render(<AgentRuntimeSettings />)
    expect(await screen.findByText('numpy failed checksum verification.')).toHaveClass('is-error')
    expect(screen.getByRole('button', { name: 'Install…' })).toBeEnabled()
  })

  it('says when the sandbox helper is missing from the build', async () => {
    installPlatform({ ...base, helperAvailable: false }, missing)
    render(<AgentRuntimeSettings />)
    expect(await screen.findByText(/sandbox helper is missing/i)).toHaveClass('is-error')
  })
})

describe('a status load that fails (SE7)', () => {
  it('keeps the section with the reason and a Retry that loads it again', async () => {
    const agentRuntimeStatus = vi.fn<() => Promise<AgentRuntimeStatus>>()
      .mockRejectedValueOnce(new Error('Error invoking remote method: helper missing'))
      .mockResolvedValue(base)
    initPlatformApi(testPlatformApi({ agentRuntimeStatus, componentFeatureStatus: vi.fn(async () => missing) }))
    render(<AgentRuntimeSettings />)
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load the agent runtime status: Error invoking remote method: helper missing")
    expect(screen.getByRole('heading', { name: 'Sandboxed agents' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByRole('button', { name: 'Install…' })).toBeInTheDocument()
    expect(agentRuntimeStatus).toHaveBeenCalledTimes(2)
  })
})
