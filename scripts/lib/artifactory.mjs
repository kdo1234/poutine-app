// One JFrog Artifactory base URL, mapped to the mirror variable each tool already reads, so a developer
// points every download the build makes (npm, Electron, Playwright, uv and its Pythons, Node, Pyodide,
// GitHub release files, Hugging Face) at an Artifactory cache by setting a single value.
//
// Nothing here is a default URL: with POUTINE_ARTIFACTORY_URL unset the result is empty and every tool
// uses its public source. A variable the developer already set (npm_config_registry and so on) always
// wins, so one tool can still be pointed somewhere else. docs/artifactory.md is the guide.

/** Repository keys, each overridable with POUTINE_ARTIFACTORY_<NAME>_REPO. Names follow docs/user-guide.md. */
export const DEFAULT_REPO_KEYS = Object.freeze({
  NPM: 'npm-remote', // npm remote of https://registry.npmjs.org
  PYPI: 'pypi-remote', // PyPI remote
  GITHUB: 'github-remote', // generic remote of https://github.com (Electron, uv, python-build-standalone, SwiftLint)
  NODEJS: 'nodejs-remote', // generic remote of https://nodejs.org
  JSDELIVR: 'jsdelivr-remote', // generic remote of https://cdn.jsdelivr.net (Pyodide)
  PLAYWRIGHT: 'playwright-remote', // generic remote of https://cdn.playwright.dev
  HF: 'hf-remote', // Hugging Face remote
})

function trimSlashes(value) {
  return String(value ?? '').trim().replace(/\/+$/, '')
}

/** <base>/<key> for a generic remote; the repository key can be overridden through the environment. */
function repoBase(base, env, name) {
  const key = trimSlashes(env[`POUTINE_ARTIFACTORY_${name}_REPO`]) || DEFAULT_REPO_KEYS[name]
  return `${base}/${key}`
}

/**
 * The environment a build needs to use the Artifactory cache, as { NAME: value }.
 * `env` is the caller's environment (process.env). A name already set there is left out of the result:
 * an explicit override is preserved, not replaced (`includeSet` keeps them, for writing a profile).
 */
export function artifactoryEnv(env = process.env, { includeSet = false } = {}) {
  const base = trimSlashes(env.POUTINE_ARTIFACTORY_URL)
  if (!base) return {}
  if (!/^https:\/\//i.test(base)) {
    throw new Error('POUTINE_ARTIFACTORY_URL must be an https:// URL such as https://host/artifactory')
  }
  const github = repoBase(base, env, 'GITHUB')
  const wanted = {
    // npm ci / npm install, and the packages that download a binary at install time.
    npm_config_registry: `${base}/api/npm/${trimSlashes(env.POUTINE_ARTIFACTORY_NPM_REPO) || DEFAULT_REPO_KEYS.NPM}`,
    ELECTRON_MIRROR: `${github}/electron/electron/releases/download/`,
    PLAYWRIGHT_DOWNLOAD_HOST: repoBase(base, env, 'PLAYWRIGHT'),
    // uv sync / uv run: the packages, and the Python builds uv downloads.
    UV_DEFAULT_INDEX: `${base}/api/pypi/${trimSlashes(env.POUTINE_ARTIFACTORY_PYPI_REPO) || DEFAULT_REPO_KEYS.PYPI}/simple`,
    UV_PYTHON_INSTALL_MIRROR: `${github}/astral-sh/python-build-standalone/releases/download`,
    // scripts/dev/node_pin.py and scripts/linux/setup.sh (the Node archive).
    POUTINE_NODE_DIST: `${repoBase(base, env, 'NODEJS')}/dist`,
    // scripts/learn-vendor-pyodide.mjs (replaces https://cdn.jsdelivr.net).
    POUTINE_PYODIDE_CDN: repoBase(base, env, 'JSDELIVR'),
    // scripts/linux/setup.sh (replaces https://github.com for the uv and SwiftLint archives).
    POUTINE_GITHUB_BASE: github,
    // Hugging Face downloads by the huggingface_hub and swift-huggingface clients.
    HF_ENDPOINT: repoBase(base, env, 'HF'),
  }
  const out = {}
  for (const [name, value] of Object.entries(wanted)) {
    if (includeSet || !env[name]) out[name] = value
  }
  return out
}

/**
 * Shell lines that set the same values for a profile, each keeping a value that is already set
 * (the `${VAR:-default}` form of ~/.zshenv). `shell` is 'zsh' | 'bash' | 'powershell'.
 * The URL itself is written as the value of POUTINE_ARTIFACTORY_URL, never as a literal in a repo file.
 */
export function profileLines(shell, env = process.env) {
  return Object.entries(artifactoryEnv(env, { includeSet: true })).map(([name, value]) =>
    shell === 'powershell'
      ? `if (-not $env:${name}) { $env:${name} = '${value.replace(/'/g, "''")}' }`
      : `export ${name}="\${${name}:-${value}}"`,
  )
}

/** The `swift package config set-mirror` commands for the GitHub packages SwiftPM resolves. */
export function swiftMirrorCommands(packageUrls, gitMirrorBase) {
  const base = trimSlashes(gitMirrorBase)
  if (!base) return []
  return packageUrls.map((original) => {
    const match = /^https:\/\/github\.com\/(.+?)(\.git)?$/.exec(original)
    if (!match) throw new Error(`not a github.com package URL: ${original}`)
    return `swift package config set-mirror --original ${original} --mirror ${base}/${match[1]}.git`
  })
}
