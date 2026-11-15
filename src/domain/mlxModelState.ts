type MlxModelState = 'notInstalled' | 'downloading' | 'loading' | 'installed' | 'loaded' | 'error' | 'unknown'

type MlxModelStateView = {
  state: MlxModelState
  label: string
  downloaded: boolean
  canDownload: boolean
  canCancel: boolean
  canDelete: boolean
}

function normalizeMlxModelState(state: string): MlxModelState {
  switch (state) {
    case 'notInstalled':
    case 'downloading':
    case 'loading':
    case 'installed':
    case 'loaded':
    case 'error':
      return state
    default:
      return 'unknown'
  }
}

export function mlxModelStateView(state: string): MlxModelStateView {
  const normalized = normalizeMlxModelState(state)
  return {
    state: normalized,
    label: mlxModelStateLabel(normalized, state),
    /** Weights are on disk: installed, being loaded into memory, or loaded. */
    downloaded: normalized === 'installed' || normalized === 'loading' || normalized === 'loaded',
    canDownload: normalized === 'notInstalled' || normalized === 'error',
    canCancel: normalized === 'downloading',
    canDelete: normalized === 'installed' || normalized === 'loading' || normalized === 'loaded' || normalized === 'error',
  }
}

/** The Models row button. Null hides it. A failed download says Retry. */
export function mlxDownloadActionLabel(state: string): 'Download' | 'Retry' | null {
  const view = mlxModelStateView(state)
  if (!view.canDownload) return null
  return view.state === 'error' ? 'Retry' : 'Download'
}

function mlxModelStateLabel(state: MlxModelState, original: string) {
  switch (state) {
    case 'notInstalled': return 'Not downloaded'
    case 'downloading': return 'Downloading'
    case 'loading': return 'Loading'
    case 'installed': return 'Downloaded'
    case 'loaded': return 'Ready'
    case 'error': return 'Download failed'
    case 'unknown': return original.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  }
}
