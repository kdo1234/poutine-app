import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { SyncEvent } from '../platform/syncBridgeTypes'
import { vaultJoinedMessage, vaultJoinPromptAfter, vaultJoinSyncCommand, vaultKeptSeparateMessage, type VaultJoinPrompt as Prompt } from '../app/vaultJoinPrompt'
import { VaultJoinPrompt } from './VaultJoinPrompt'

const needsConsent: SyncEvent = {
  kind: 'vault_join',
  errorCode: 'needs_consent',
  message: 'This device has its own notes and has never synced with Alex’s iPad. Join merges the two vaults into one; Keep separate leaves both as they are.',
  device: { id: 'ipad_alex', name: 'Alex’s iPad' },
}

describe('vault join prompt (J4-1: two unrelated vaults never merge without the user)', () => {
  it('opens on needs_consent, closes on joined, and ignores other events', () => {
    const prompt = vaultJoinPromptAfter(null, needsConsent)
    expect(prompt).toEqual({ deviceId: 'ipad_alex', deviceName: 'Alex’s iPad', message: needsConsent.message })
    expect(vaultJoinPromptAfter(prompt, { kind: 'sync_complete', status: 'error' })).toBe(prompt)
    const joined: SyncEvent = { kind: 'vault_join', errorCode: 'joined', message: 'Joined Alex’s iPad’s vault.', device: { id: 'ipad_alex', name: 'Alex’s iPad' } }
    expect(vaultJoinPromptAfter(prompt, joined)).toBeNull()
    expect(vaultJoinedMessage(joined)).toBe('Joined Alex’s iPad’s vault.')
    expect(vaultJoinedMessage(needsConsent)).toBeNull()
  })

  it('joins the vault the prompt asked about, not the vault of the window that clicks Join (SEC-9)', () => {
    const prompt = vaultJoinPromptAfter(null, { ...needsConsent, repoPath: '/vaults/A' }) as Prompt
    expect(prompt.repoPath).toBe('/vaults/A')
    expect(vaultJoinSyncCommand(prompt)).toEqual({ command: 'sync', deviceId: 'ipad_alex', deviceName: 'Alex’s iPad', joinVault: true, repoPath: '/vaults/A' })
    // A single-vault bridge (iOS) names no vault: the command addresses its one vault.
    expect(vaultJoinSyncCommand(vaultJoinPromptAfter(null, needsConsent) as Prompt)).not.toHaveProperty('repoPath')
  })

  it('offers Join (merge) and Keep separate, and each hands back the prompt', () => {
    const prompt = vaultJoinPromptAfter(null, needsConsent) as Prompt
    const onJoin = vi.fn()
    const onKeepSeparate = vi.fn()
    const { rerender } = render(<VaultJoinPrompt prompt={prompt} onJoin={onJoin} onKeepSeparate={onKeepSeparate} />)
    expect(screen.getByRole('alert').textContent).toBe(needsConsent.message)
    fireEvent.click(screen.getByRole('button', { name: 'Join (merge)' }))
    expect(onJoin).toHaveBeenCalledWith(prompt)
    fireEvent.click(screen.getByRole('button', { name: 'Keep separate' }))
    expect(onKeepSeparate).toHaveBeenCalledWith(prompt)
    expect(vaultKeptSeparateMessage(prompt)).toBe('Kept this vault separate from Alex’s iPad. Nothing was merged.')
    rerender(<VaultJoinPrompt prompt={null} onJoin={onJoin} onKeepSeparate={onKeepSeparate} />)
    expect(screen.queryByRole('region', { name: 'Merge two vaults' })).toBeNull()
  })
})
