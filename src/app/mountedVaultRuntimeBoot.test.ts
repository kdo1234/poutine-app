// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { vaultChangeEvent } from '../domain/vaultChangeEvents'
import { chatListChangedEvent } from '../services/chatVault'
import { defaultVaultSettings } from '../services/vaultSettings'
import { carryRecordedVaultIdAdoptions } from '../services/vaultIdAdoptionRecord'
import { OwnedVaultRuntime } from './mountedVaultRuntimeBoot'

vi.mock('../services/vaultIdAdoptionRecord', () => ({ carryRecordedVaultIdAdoptions: vi.fn(async () => {}) }))

const root = '/vaults/A'
type Applier = { applyChanges: (changes: ReturnType<typeof vaultChangeEvent>[]) => Promise<void> }

describe('a mounted vault runtime applies synced changes', () => {
  afterEach(() => vi.restoreAllMocks())

  it('a synced chat change is dispatched, one event per chat', async () => {
    const heard: unknown[] = []
    const listen = (event: Event) => heard.push((event as CustomEvent).detail)
    window.addEventListener(chatListChangedEvent, listen)
    const runtime = new OwnedVaultRuntime({ vaultId: 'vault_a', path: root }, defaultVaultSettings, { mountedVaults: () => [{ vaultId: 'vault_a', path: root }], changed: vi.fn() })
    await (runtime as unknown as Applier).applyChanges([
      vaultChangeEvent(root, 'chat/chat_260509_120000_0a0a.jsonl', 'change', 'sync'),
      vaultChangeEvent(root, 'chat/chat_260509_120000_0a0a.json', 'change', 'sync'),
    ])
    window.removeEventListener(chatListChangedEvent, listen)
    expect(heard).toEqual([{ remoteId: 'chat_260509_120000_0a0a', action: 'upsert' }])
  })

  it('a mount carries the vault\'s recorded id adoptions once, before it reads the vault', async () => {
    const order: string[] = []
    vi.mocked(carryRecordedVaultIdAdoptions).mockImplementationOnce(async () => { order.push('carry') })
    const runtime = new OwnedVaultRuntime({ vaultId: 'vault_a', path: root }, { ...defaultVaultSettings, vaultId: 'vault_a' }, { mountedVaults: () => [{ vaultId: 'vault_a', path: root }], changed: vi.fn() })
    const api = { watchVault: vi.fn(async () => { order.push('watch'); return {} }) }
    await runtime.boot(api as never).catch(() => {})
    expect(carryRecordedVaultIdAdoptions).toHaveBeenCalledWith(root, 'vault_a')
    expect(order.slice(0, 2)).toEqual(['carry', 'watch'])
  })
})
