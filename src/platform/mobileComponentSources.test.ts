import { describe, expect, it } from 'vitest'
import { mobileComponentSourceTest, mobileComponentSourcesStatus, mobileSourceSaveRequest } from './mobileComponentSources'

describe('iPhone/iPad download sources', () => {
  it('shows the one Hugging Face row with where its token is bound', () => {
    expect(mobileComponentSourcesStatus({ defaultUrl: 'https://hub.example', url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf', tokenSaved: true, tokenOrigin: 'https://acme.jfrog.io' }).rows).toEqual([
      expect.objectContaining({ ecosystem: 'huggingface', defaultUrl: 'https://hub.example', url: 'https://acme.jfrog.io/artifactory/api/huggingfaceml/hf', token: { saved: true, origin: 'https://acme.jfrog.io' }, testArtifact: 'mlx-community/Qwen3.5-2B-4bit/config.json', testCheck: 'checks it is a model config' }),
    ])
    expect(mobileComponentSourcesStatus({ defaultUrl: 'https://hub.example', tokenSaved: false }).rows[0]).toMatchObject({ url: null, token: { saved: false } })
  })

  it('saves Default as no URL, keeps or clears the token, and refuses other sources', () => {
    expect(mobileSourceSaveRequest({ ecosystem: 'huggingface', url: null })).toEqual({})
    expect(mobileSourceSaveRequest({ ecosystem: 'huggingface', url: 'https://m.example/hf', token: '' })).toEqual({ url: 'https://m.example/hf', token: '' })
    expect(mobileSourceSaveRequest({ ecosystem: 'pypi', url: 'https://m.example/simple' })).toMatchObject({ ok: false })
  })

  it('tests only the Hugging Face row, and a plugin failure is the result', async () => {
    const passed = { ok: true, host: 'acme.jfrog.io', message: 'Downloaded mlx-community/Qwen3.5-2B-4bit/config.json.' }
    await expect(mobileComponentSourceTest('huggingface', () => Promise.resolve(passed))).resolves.toEqual(passed)
    await expect(mobileComponentSourceTest('npm', () => Promise.resolve(passed))).resolves.toMatchObject({ ok: false })
    await expect(mobileComponentSourceTest('huggingface', () => Promise.reject(new Error('plugin gone')))).resolves.toMatchObject({ ok: false, message: expect.stringContaining('plugin gone') })
  })
})
