import { networkInterfaces } from 'node:os'

export const buildModes = ['dev-live', 'dev-bundled', 'prod']

export function normalizeBuildMode(value, isDev = false) {
  return buildModes.includes(value) ? value : isDev ? 'dev-bundled' : 'prod'
}

export function localNetworkHost() {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address
    }
  }
  return '127.0.0.1'
}

export function mobileLiveServerUrl({ host = localNetworkHost(), port = 5173 } = {}) {
  return `http://${host}:${port}`
}

export function capacitorConfigWithLiveServer(config, env = process.env) {
  const live = env.POUTINE_CAP_LIVE === '1'
  if (!live) {
    const { server: _server, ...rest } = config
    return rest
  }
  const url = env.POUTINE_CAP_SERVER_URL || mobileLiveServerUrl()
  return {
    ...config,
    server: {
      ...(config.server ?? {}),
      url,
      cleartext: true,
    },
  }
}

export function hasCapacitorLiveServer(config) {
  return Boolean(config?.server?.url)
}
