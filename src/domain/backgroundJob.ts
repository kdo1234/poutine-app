export type BackgroundJobPhase = 'running' | 'paused' | 'stopping' | 'complete' | 'cancelled' | 'error'

export type BackgroundJob = {
  id: string
  type: 'pairs' | 'eval' | 'model-comparison' | 'routine' | 'import' | 'backup' | 'transcription'
  title: string
  sourceTabId?: string
  filePath?: string
  configFilePath?: string
  phase: BackgroundJobPhase
  currentStep: string
  startedAt: string
  updatedAt: string
  eta?: string
  elapsedMs?: number
  log: string[]
}
