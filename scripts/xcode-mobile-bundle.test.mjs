import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { shBin } from './lib/systemBins.mjs'
import { describe, expect, it } from 'vitest'
import { mobileViteBuildMode } from './mobile-build.mjs'
import { environmentForXcodeBundle, releaseLiveServerError, runXcodeMobileBundle } from './xcode-mobile-bundle.mjs'

const projectPath = 'ios/App/App/App.xcodeproj/project.pbxproj'

function appBundleShellScript() {
  const project = readFileSync(projectPath, 'utf8')
  const encoded = /\/\* Build bundled web app \*\/ = \{[\s\S]*?shellScript = "((?:\\.|[^"\\])*)";/u.exec(project)?.[1]
  if (!encoded) throw new Error('Build bundled web app shell script not found')
  return JSON.parse(`"${encoded}"`)
}

function releaseShellBlock(script) {
  const block = /if \[ "\$\{CONFIGURATION\}" = "Release" \]; then\n(?:  .*\n)*fi\n/u.exec(script)?.[0]
  if (!block) throw new Error('Release branch missing from the App web-bundle phase')
  return block
}

function shellEnvAfter(block, env) {
  const result = spawnSync(shBin, ['-c', `${block}node -e 'process.stdout.write(JSON.stringify({ POUTINE_MOBILE_ENV: process.env.POUTINE_MOBILE_ENV ?? null, POUTINE_CAP_LIVE: process.env.POUTINE_CAP_LIVE ?? null }))'`], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
  })
  expect(result.status).toBe(0)
  return JSON.parse(result.stdout)
}

describe('iOS Release web bundle (DS2-02)', () => {
  it('the App run-script sets prod for Release and clears a live server', () => {
    const script = appBundleShellScript()
    const block = releaseShellBlock(script)
    expect(block).toContain('export POUTINE_MOBILE_ENV=prod')
    expect(block).toContain('unset POUTINE_CAP_LIVE')
    expect(script.indexOf(block)).toBeLessThan(script.indexOf('npm run mobile:xcode-bundle'))
    expect(shellEnvAfter(block, {
      CONFIGURATION: 'Release',
      POUTINE_MOBILE_ENV: 'dev',
      POUTINE_CAP_LIVE: '1',
    })).toEqual({ POUTINE_MOBILE_ENV: 'prod', POUTINE_CAP_LIVE: null })
    expect(shellEnvAfter(block, {
      CONFIGURATION: 'Debug',
      POUTINE_MOBILE_ENV: 'dev',
      POUTINE_CAP_LIVE: '1',
    })).toEqual({ POUTINE_MOBILE_ENV: 'dev', POUTINE_CAP_LIVE: '1' })
    expect(script).toContain('[ "${CONFIGURATION}" != "Release" ] && [ "${POUTINE_SKIP_XCODE_WEB_BUNDLE:-0}" = "1" ]')
    const probe = script.replace('npm run mobile:xcode-bundle', 'echo RAN_BUNDLE')
    const releaseSkip = spawnSync(shBin, ['-c', probe], {
      env: { ...process.env, CONFIGURATION: 'Release', POUTINE_SKIP_XCODE_WEB_BUNDLE: '1', SRCROOT: process.cwd() },
      encoding: 'utf8',
    })
    expect(releaseSkip.status).toBe(0)
    expect(releaseSkip.stdout).toContain('RAN_BUNDLE')
    const debugSkip = spawnSync(shBin, ['-c', probe], {
      env: { ...process.env, CONFIGURATION: 'Debug', POUTINE_SKIP_XCODE_WEB_BUNDLE: '1', SRCROOT: process.cwd() },
      encoding: 'utf8',
    })
    expect(debugSkip.status).toBe(0)
    expect(debugSkip.stdout).toContain('Skipping mobile web bundle build')
    expect(debugSkip.stdout).not.toContain('RAN_BUNDLE')
  })

  it('xcode-mobile-bundle refuses a live server in a Release configuration', () => {
    const commands = []
    const configPath = 'ios/App/App/App/capacitor.config.json'
    const config = { server: { url: 'http://10.0.0.2:5173', cleartext: true } }
    expect(releaseLiveServerError({ CONFIGURATION: 'Release' }, config, configPath)).toMatch(/server\.url \(http:\/\/10\.0\.0\.2:5173\)/)
    expect(releaseLiveServerError({ CONFIGURATION: 'Debug' }, config, configPath)).toBeNull()
    expect(() => runXcodeMobileBundle({
      env: { CONFIGURATION: 'Release', POUTINE_CAP_LIVE: '1', POUTINE_MOBILE_ENV: 'dev' },
      runCommand: (command, args, commandEnv) => {
        commands.push({ command, args, commandEnv })
      },
      readConfig: () => ({ config, configPath }),
      distMobileExists: () => true,
      publishBundle: () => {},
      prepareLivePlaceholder: () => {
        throw new Error('Release must not skip the web bundle for a live server')
      },
    })).toThrow(`Production mobile build blocked: ${configPath} contains server.url (http://10.0.0.2:5173). Run a non-live mobile sync/build first.`)
    expect(commands.map(({ command, args }) => [command, ...args])).toEqual([
      ['npm', 'run', 'build:mobile'],
      [process.execPath, 'scripts/patch-ios-config.mjs'],
    ])
    expect(commands.every(({ commandEnv }) => commandEnv.POUTINE_MOBILE_ENV === 'prod' && commandEnv.POUTINE_CAP_LIVE === undefined)).toBe(true)
  })

  it('runs the production live-server assertion after a Release bundle with no server.url', () => {
    const commands = []
    runXcodeMobileBundle({
      env: { CONFIGURATION: 'Release', POUTINE_CAP_LIVE: '1' },
      runCommand: (command, args, commandEnv) => {
        commands.push({ command, args, commandEnv })
      },
      readConfig: () => ({ config: { appId: 'app.poutine.mobile' }, configPath: 'ios/App/App/App/capacitor.config.json' }),
      distMobileExists: () => true,
      publishBundle: () => {},
      prepareLivePlaceholder: () => {
        throw new Error('Release must not skip the web bundle')
      },
    })
    expect(commands.map(({ args }) => args.join(' '))).toEqual([
      'run build:mobile',
      'scripts/patch-ios-config.mjs',
      'scripts/assert-no-capacitor-live-server.mjs',
    ])
    expect(environmentForXcodeBundle({ CONFIGURATION: 'Release', POUTINE_CAP_LIVE: '1' }).POUTINE_CAP_LIVE).toBeUndefined()
  })

  it('keeps the live skip for a Debug build', () => {
    const commands = []
    let placeholder = false
    runXcodeMobileBundle({
      env: { CONFIGURATION: 'Debug', POUTINE_CAP_LIVE: '1' },
      runCommand: (command, args) => {
        commands.push([command, ...args])
      },
      readConfig: () => {
        throw new Error('Debug live reload does not apply the release guard')
      },
      distMobileExists: () => {
        throw new Error('Debug live reload does not build the web bundle')
      },
      publishBundle: () => {
        throw new Error('Debug live reload does not publish the web bundle')
      },
      prepareLivePlaceholder: () => {
        placeholder = true
      },
    })
    expect(placeholder).toBe(true)
    expect(commands).toEqual([[process.execPath, 'scripts/patch-ios-config.mjs']])
  })

  it('selects the prod Vite mode for a Release configuration', () => {
    expect(mobileViteBuildMode({ CONFIGURATION: 'Release', VITE_POUTINE_BUILD_MODE: 'dev-bundled', POUTINE_CAP_LIVE: '1' })).toBe('prod')
    expect(mobileViteBuildMode({ CONFIGURATION: 'Release' })).toBe('prod')
    expect(mobileViteBuildMode({ CONFIGURATION: 'Debug' })).toBe('dev-bundled')
    expect(mobileViteBuildMode({})).toBe('dev-bundled')
    expect(mobileViteBuildMode({ POUTINE_MOBILE_ENV: 'prod' })).toBe('prod')
    expect(mobileViteBuildMode({ VITE_POUTINE_BUILD_MODE: 'dev-live' })).toBe('dev-live')
  })
})
