import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../platform/platformApi', () => {
  const platformApi = vi.fn()
  return { platformApi, corePlatformApi: () => platformApi() }
})
const writeVaultFile = vi.fn(async () => ({ ok: true }))
vi.mock('./vaultWriteCoordinatorRegistry', () => ({ vaultWriteCoordinatorFor: () => ({ writeVaultFile }) }))

const { platformApi } = await import('../platform/platformApi')
const {
  cacheRemoteImage,
  cacheRemoteImageBytes,
  cachedRemoteImagePath,
  findCachedRemoteImages,
  remoteImageCacheKey,
  remoteImageCacheVersion,
  resetRemoteImageCacheForTests,
} = await import('./remoteImageCache')

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const encode = vi.fn(async () => ({ bytes: Uint8Array.from([1, 2, 3]), extension: 'webp' }))
const url = 'https://images.example.com/marigold.png'

beforeEach(() => {
  resetRemoteImageCacheForTests()
  writeVaultFile.mockClear()
  encode.mockClear()
})

describe('remote image cache', () => {
  it('keys an address by the SHA-256 of the trimmed address', () => {
    expect(remoteImageCacheKey('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(remoteImageCacheKey(`  ${url} `)).toBe(remoteImageCacheKey(url))
  })

  it('downloads, re-encodes and writes the image into the vault, then knows it is cached', async () => {
    const fetchRemoteImage = vi.fn(async () => ({ ok: true as const, bytes: png, mimeType: 'image/png' as const }))
    vi.mocked(platformApi).mockReturnValue({ fetchRemoteImage } as never)
    const before = remoteImageCacheVersion()

    const path = await cacheRemoteImage('/vault', url, encode)

    const expected = `/vault/web-images/${remoteImageCacheKey(url)}.webp`
    expect(path).toBe(expected)
    expect(fetchRemoteImage).toHaveBeenCalledWith(url)
    expect(encode).toHaveBeenCalledWith(png, 'image/png')
    expect(writeVaultFile).toHaveBeenCalledWith('/vault', expected, Uint8Array.from([1, 2, 3]))
    expect(cachedRemoteImagePath('/vault', url)).toBe(expected)
    expect(remoteImageCacheVersion()).toBeGreaterThan(before)
    // Cached: no second download.
    await cacheRemoteImage('/vault', url, encode)
    expect(fetchRemoteImage).toHaveBeenCalledTimes(1)
  })

  it('downloads an address once while a download of it is running', async () => {
    let release: () => void = () => undefined
    const fetchRemoteImage = vi.fn(() => new Promise((resolve) => {
      release = () => resolve({ ok: true, bytes: png, mimeType: 'image/png' })
    }))
    vi.mocked(platformApi).mockReturnValue({ fetchRemoteImage } as never)
    const first = cacheRemoteImage('/vault', url, encode)
    const second = cacheRemoteImage('/vault', url, encode)
    release()
    await expect(Promise.all([first, second])).resolves.toHaveLength(2)
    expect(fetchRemoteImage).toHaveBeenCalledTimes(1)
  })

  it('never asks the native side for a refused address, and says why a download failed', async () => {
    const fetchRemoteImage = vi.fn(async () => ({ ok: false as const, reason: 'http-error' as const, status: 404 }))
    vi.mocked(platformApi).mockReturnValue({ fetchRemoteImage } as never)
    await expect(cacheRemoteImage('/vault', 'https://192.168.1.2/a.png', encode)).rejects.toThrow('local network')
    expect(fetchRemoteImage).not.toHaveBeenCalled()
    await expect(cacheRemoteImage('/vault', url, encode)).rejects.toThrow('(HTTP 404)')
    expect(writeVaultFile).not.toHaveBeenCalled()
    expect(cachedRemoteImagePath('/vault', url)).toBe('')
  })

  it('finds an opened note\'s cached images by their file names, each address once, without listing the folder', async () => {
    const key = remoteImageCacheKey(url)
    const fileExists = vi.fn(async (path: string) => path === `/vault/web-images/${key}.png`)
    vi.mocked(platformApi).mockReturnValue({ fileExists } as never)
    const before = remoteImageCacheVersion()
    await findCachedRemoteImages('/vault', [url, 'https://images.example.com/missing.png'])
    expect(cachedRemoteImagePath('/vault', url)).toBe(`/vault/web-images/${key}.png`)
    expect(cachedRemoteImagePath('/vault', 'https://images.example.com/missing.png')).toBe('')
    expect(remoteImageCacheVersion()).toBeGreaterThan(before)
    const calls = fileExists.mock.calls.length
    await findCachedRemoteImages('/vault', [url, 'https://images.example.com/missing.png'])
    expect(fileExists.mock.calls.length).toBe(calls)
    expect(cachedRemoteImagePath('/other-vault', url)).toBe('')
  })

  it('stores image bytes the browser handed over under their address, without downloading', async () => {
    const fetchRemoteImage = vi.fn()
    vi.mocked(platformApi).mockReturnValue({ fetchRemoteImage } as never)
    const path = await cacheRemoteImageBytes('/vault', url, png, encode)
    expect(path).toBe(`/vault/web-images/${remoteImageCacheKey(url)}.webp`)
    expect(encode).toHaveBeenCalledWith(png, 'image/png')
    expect(fetchRemoteImage).not.toHaveBeenCalled()
    expect(cachedRemoteImagePath('/vault', url)).toBe(path)
    await expect(cacheRemoteImageBytes('/vault', 'https://images.example.com/fake.png', new TextEncoder().encode('<svg/>'), encode)).rejects.toThrow('not a PNG')
  })
})
