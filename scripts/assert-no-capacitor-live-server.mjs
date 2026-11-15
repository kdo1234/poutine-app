#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { hasCapacitorLiveServer } from './build-mode.mjs'

const configPath = resolve(process.cwd(), 'ios/App/App/App/capacitor.config.json')
const config = JSON.parse(readFileSync(configPath, 'utf8'))

if (hasCapacitorLiveServer(config)) {
  console.error(`Production mobile build blocked: ${configPath} contains server.url (${config.server.url}). Run a non-live mobile sync/build first.`)
  process.exit(1)
}

console.log('Capacitor production config has no live server URL.')
