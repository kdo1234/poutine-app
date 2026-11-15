export type PoutineBuildMode = 'dev-live' | 'dev-bundled' | 'prod'

export type PoutineBuildInfo = {
  mode: PoutineBuildMode
  gitSha: string
  /** package.json version (vite.config.ts defines it); '' when unknown. */
  appVersion: string
  gitBranch: string
  builtAt: string
  serverUrl: string
}

export function normalizeBuildMode(value: unknown, isDev = false): PoutineBuildMode {
  if (value === 'dev-live' || value === 'dev-bundled' || value === 'prod') return value
  return isDev ? 'dev-bundled' : 'prod'
}

export function buildModeDisplayName(mode: PoutineBuildMode) {
  if (mode === 'dev-live') return 'Dev Live'
  if (mode === 'dev-bundled') return 'Dev Bundled'
  return 'Production'
}

export function buildInfoLabel(info: PoutineBuildInfo) {
  const sha = info.gitSha.trim()
  return sha ? `${buildModeDisplayName(info.mode)} · ${sha.slice(0, 8)}` : buildModeDisplayName(info.mode)
}

export function buildInfoTooltip(info: PoutineBuildInfo) {
  const parts = [`Build: ${buildInfoLabel(info)}`]
  if (info.builtAt) parts.push(`Built: ${info.builtAt}`)
  if (info.serverUrl) parts.push(`Mobile live server: ${info.serverUrl}`)
  return parts.join('\n')
}

export function isDevBuildMode(mode: PoutineBuildMode) {
  return mode !== 'prod'
}

function envString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export const buildInfo: PoutineBuildInfo = {
  mode: normalizeBuildMode(import.meta.env.VITE_POUTINE_BUILD_MODE, import.meta.env.DEV),
  gitSha: envString(import.meta.env.VITE_POUTINE_GIT_SHA),
  appVersion: envString(import.meta.env.VITE_POUTINE_APP_VERSION),
  gitBranch: envString(import.meta.env.VITE_POUTINE_GIT_BRANCH),
  builtAt: envString(import.meta.env.VITE_POUTINE_BUILT_AT),
  serverUrl: envString(import.meta.env.VITE_POUTINE_BUILD_SERVER_URL),
}
