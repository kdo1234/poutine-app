import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createSecretDestinations } from '../secretDestinations'
import { memorySecretStore } from '../testFixtures/memorySecretStore'
import {
  componentSourceAuth,
  customSourceUrl,
  genericDownloadUrl,
  huggingFaceFileUrl,
  npmTarballUrl,
  pypiArtifactUrl,
  readComponentSources,
  setComponentSourceToken,
  writeComponentSources,
  type ComponentSources,
} from './componentSources'
import { useTempDirs } from '../../src/test/tempDirs'

// eslint-disable-next-line react-hooks/rules-of-hooks -- useTempDirs registers vitest cleanup; it is not a React hook
const temp = useTempDirs('poutine-', { until: 'all' })

const revision = 'a'.repeat(40)
const mirror: ComponentSources = {
  npm: 'https://acme.jfrog.io/artifactory/api/npm/npm-remote',
  huggingface: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-remote',
  generic: 'https://acme.jfrog.io/artifactory/github-remote',
}


describe('component sources: where bytes come from', () => {
  it.each([
    ['npm, Default', npmTarballUrl({}, '@anthropic-ai/claude-code', '2.1.0'), 'https://registry.npmjs.org/@anthropic-ai/claude-code/-/claude-code-2.1.0.tgz'],
    ['npm, mirror', npmTarballUrl(mirror, 'left-pad', '1.3.0'), 'https://acme.jfrog.io/artifactory/api/npm/npm-remote/left-pad/-/left-pad-1.3.0.tgz'],
    ['Hugging Face, Default', huggingFaceFileUrl({}, 'org/model', revision, 'sub dir/w.gguf'), `https://huggingface.co/org/model/resolve/${revision}/sub%20dir/w.gguf`],
    ['Hugging Face, mirror', huggingFaceFileUrl(mirror, 'org/model', revision, 'w.gguf'), `https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-remote/org/model/resolve/${revision}/w.gguf`],
    ['Generic, Default', genericDownloadUrl({}, 'https://github.com/o/r/releases/download/v1/a.tgz'), 'https://github.com/o/r/releases/download/v1/a.tgz'],
    ['Generic, mirror', genericDownloadUrl(mirror, 'https://github.com/o/r/releases/download/v1/a.tgz'), 'https://acme.jfrog.io/artifactory/github-remote/o/r/releases/download/v1/a.tgz'],
  ])('%s', (_label, actual, expected) => {
    expect(actual).toBe(expected)
  })

  it.each([
    ['a revision that is not 40-hex', () => huggingFaceFileUrl({}, 'org/model', 'main', 'w.gguf'), /40-hex revision/],
    ['a Generic mirror of a host other than GitHub', () => genericDownloadUrl(mirror, 'https://example.com/a.tgz'), /mirrors GitHub only/],
  ])('refuses %s', (_label, run, message) => {
    expect(run).toThrow(message)
  })

  it.each([
    ['https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple/', 'https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple'],
    ['http://127.0.0.1:8081/simple', 'http://127.0.0.1:8081/simple'],
  ])('accepts the custom URL %s', (raw, normalized) => {
    expect(customSourceUrl(raw)).toBe(normalized)
  })

  it.each([
    ['plain http to another host', 'http://mirror.example/simple', /must use https/],
    ['credentials in the URL', 'https://user:pw@mirror.example/simple', /credentials/],
    ['a query', 'https://mirror.example/simple?token=x', /credentials, a query/],
    ['not a URL', 'mirror', /not a URL/],
  ])('refuses %s as a custom source', (_label, raw, message) => {
    expect(() => customSourceUrl(raw)).toThrow(message)
  })

  it('finds a locked wheel on a PEP 503 index page by its exact file name, or fails closed', async () => {
    const sources = { pypi: 'https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple' }
    const readPage = vi.fn(async () => '<a href="../../packages/x/numpy-2.0-py3-none-any.whl#sha256=00">numpy-2.0-py3-none-any.whl</a><a href="numpy-1.0.tar.gz">old</a>')
    await expect(pypiArtifactUrl(sources, { name: 'NumPy', filename: 'numpy-2.0-py3-none-any.whl', url: 'https://unused/x.whl' }, readPage))
      .resolves.toBe('https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/packages/x/numpy-2.0-py3-none-any.whl')
    expect(readPage).toHaveBeenCalledWith('https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple/numpy/')
    await expect(pypiArtifactUrl(sources, { name: 'numpy', filename: 'numpy-3.0-py3-none-any.whl', url: 'https://unused/x.whl' }, readPage)).rejects.toThrow(/is not listed/)
    await expect(pypiArtifactUrl({}, { name: 'numpy', filename: 'n.whl', url: 'https://lock/n.whl' }, readPage)).resolves.toBe('https://lock/n.whl')
  })
})

describe('component sources: sources.json and tokens', () => {
  const base = temp.make('poutine-component-sources-')
  afterAll(() => rmSync(base, { recursive: true, force: true }))

  it('round-trips the saved sources; no file is all Default; a broken file fails closed', () => {
    const root = join(base, 'roundtrip')
    mkdirSync(root)
    expect(readComponentSources(root)).toEqual({})
    writeComponentSources(root, { ...mirror, pypi: 'https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple/' })
    expect(readComponentSources(root)).toEqual({ ...mirror, pypi: 'https://acme.jfrog.io/artifactory/api/pypi/pypi-remote/simple' })
    writeFileSync(join(root, 'sources.json'), '{ not json')
    expect(() => readComponentSources(root)).toThrow(/not valid JSON/)
    writeFileSync(join(root, 'sources.json'), JSON.stringify({ maven: 'https://x.example' }))
    expect(() => readComponentSources(root)).toThrow(/Unknown download source/)
    expect(() => writeComponentSources(root, { npm: 'http://mirror.example' })).toThrow(/must use https/)
  })

  it('sends a token only to the origin it was saved for', async () => {
    const store = memorySecretStore()
    const secrets = { store, destinations: createSecretDestinations({ store, confirm: async () => true }) }
    const sources = { huggingface: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf-remote' }
    expect(await componentSourceAuth(secrets, sources, 'huggingface')).toBeNull()
    await setComponentSourceToken(secrets, 'huggingface', sources.huggingface, 'tok-1')
    expect(await componentSourceAuth(secrets, sources, 'huggingface')).toEqual({ origin: 'https://acme.jfrog.io', authorization: 'Bearer tok-1' })
    // An Artifactory user name with its token goes as Basic.
    await setComponentSourceToken(secrets, 'huggingface', sources.huggingface, 'reader:tok-2')
    expect(await componentSourceAuth(secrets, sources, 'huggingface')).toEqual({ origin: 'https://acme.jfrog.io', authorization: `Basic ${Buffer.from('reader:tok-2').toString('base64')}` })
    // The source moved to another host without re-entering the token: the token stays behind.
    expect(await componentSourceAuth(secrets, { huggingface: 'https://other.example/hf' }, 'huggingface')).toBeNull()
    // Default sources never get a token.
    expect(await componentSourceAuth(secrets, {}, 'huggingface')).toBeNull()
    await setComponentSourceToken(secrets, 'huggingface', sources.huggingface, '')
    expect(await componentSourceAuth(secrets, sources, 'huggingface')).toBeNull()
  })
})
