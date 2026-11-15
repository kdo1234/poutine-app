import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { ensureDelegatingElectronInstall } = require('../../electron/electronDistInstall.cjs') as {
  ensureDelegatingElectronInstall: (installJs?: string) => boolean
}

ensureDelegatingElectronInstall()
