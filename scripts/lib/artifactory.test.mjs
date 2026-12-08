import { describe, expect, it } from 'vitest'
import { main, githubPackageUrls } from '../artifactory-env.mjs'
import { artifactoryEnv, profileLines, swiftMirrorCommands } from './artifactory.mjs'

const BASE = 'https://art.example.com/artifactory'

describe('Artifactory mirror environment', () => {
  it('sets nothing without a base URL, so every tool keeps its public source', () => {
    expect(artifactoryEnv({})).toEqual({})
  })

  it('maps one base URL to each tool\'s own mirror variable', () => {
    const env = artifactoryEnv({ POUTINE_ARTIFACTORY_URL: `${BASE}/` })
    expect(env.npm_config_registry).toBe(`${BASE}/api/npm/npm-remote`)
    expect(env.UV_DEFAULT_INDEX).toBe(`${BASE}/api/pypi/pypi-remote/simple`)
    expect(env.UV_PYTHON_INSTALL_MIRROR).toBe(`${BASE}/github-remote/astral-sh/python-build-standalone/releases/download`)
    expect(env.ELECTRON_MIRROR).toBe(`${BASE}/github-remote/electron/electron/releases/download/`)
    expect(env.POUTINE_NODE_DIST).toBe(`${BASE}/nodejs-remote/dist`)
    expect(env.POUTINE_PYODIDE_CDN).toBe(`${BASE}/jsdelivr-remote`)
    expect(env.HF_ENDPOINT).toBe(`${BASE}/hf-remote`)
  })

  it('takes repository keys from the environment', () => {
    const env = artifactoryEnv({ POUTINE_ARTIFACTORY_URL: BASE, POUTINE_ARTIFACTORY_NPM_REPO: 'my-npm', POUTINE_ARTIFACTORY_GITHUB_REPO: 'gh' })
    expect(env.npm_config_registry).toBe(`${BASE}/api/npm/my-npm`)
    expect(env.POUTINE_GITHUB_BASE).toBe(`${BASE}/gh`)
  })

  it('keeps a variable the developer already set', () => {
    const env = artifactoryEnv({ POUTINE_ARTIFACTORY_URL: BASE, npm_config_registry: 'https://other.example.com/npm' })
    expect(env.npm_config_registry).toBeUndefined()
    expect(env.UV_DEFAULT_INDEX).toBeDefined()
  })

  it('refuses a plain http URL, so a token or package never travels in the clear', () => {
    expect(() => artifactoryEnv({ POUTINE_ARTIFACTORY_URL: 'http://art.example.com/artifactory' })).toThrow('https://')
  })

  it('writes profile lines that keep an existing value, in zsh and PowerShell', () => {
    const env = { POUTINE_ARTIFACTORY_URL: BASE, npm_config_registry: 'https://other.example.com/npm' }
    expect(profileLines('zsh', env)).toContain(`export npm_config_registry="\${npm_config_registry:-${BASE}/api/npm/npm-remote}"`)
    expect(profileLines('powershell', env)).toContain(`if (-not $env:npm_config_registry) { $env:npm_config_registry = '${BASE}/api/npm/npm-remote' }`)
  })

  it('reads the GitHub Swift packages from the manifests and prints one set-mirror command each', () => {
    const urls = githubPackageUrls()
    expect(urls).toContain('https://github.com/apple/swift-crypto.git')
    const commands = swiftMirrorCommands(urls, 'https://git.example.com/mirror/')
    expect(commands).toContain('swift package config set-mirror --original https://github.com/apple/swift-crypto.git --mirror https://git.example.com/mirror/apple/swift-crypto.git')
    expect(commands).toHaveLength(urls.length)
  })

  it('the command line explains a missing base URL', () => {
    expect(() => main(['--shell', 'zsh'], {})).toThrow('POUTINE_ARTIFACTORY_URL')
  })
})
