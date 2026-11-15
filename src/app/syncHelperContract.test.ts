// @vitest-environment node
import { describe, expect, it } from 'vitest'
import contract from '../../shared/contracts/native/lan-sync-helper.json' with { type: 'json' }
import fixtures from '../../shared/contracts/native/fixtures/lan-sync-helper.json' with { type: 'json' }
import {
  rendererOnlySyncCommandNames,
  rendererOnlySyncEventKinds,
  syncHelperCommandNames,
  syncHelperEventKinds,
  type SyncHelperCommandWire,
  type SyncHelperEventWire,
} from '../platform/nativeContracts.generated'
import { isSyncCommand, isSyncEvent, type SyncCommand, type SyncCommandName, type SyncEvent, type SyncEventKind } from './syncBridge'

// TS half of shared/contracts/native/lan-sync-helper.json (the Mac helper's
// stdio protocol). The Swift helper decodes/re-encodes the same fixture lines
// (HelperProtocolContractTests.swift).

type Exact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
// Renderer-only command fields: filled in / stripped by Electron main before a
// command reaches the helper's stdin.
type RendererOnlyCommandField = 'remoteTokenVaultKey' | 'keyAgreementPublicKey'
// Renderer-only event fields: synthesized by the iOS adapter. (repoPath/vaultId are
// wire fields now: the helper's per-vault contexts tag repo-scoped events.)
type RendererOnlyEventField = 'conflicts'
// Wire event fields Electron main folds away (pairing -> device, electron/main.ts) or
// takes off the event: the advertise reply's pairingInvitation carries the pairing code
// and goes only to the asking window (electron/lanSyncPairingInvitation.ts).
type MainFoldedEventField = 'pairing' | 'pairingInvitation'
// Event fields Electron main adds before fan-out: one id per event, the same in every window.
type MainAddedEventField = 'eventId'

const commandNamesMatch: Exact<SyncCommandName, SyncHelperCommandWire['command'] | typeof rendererOnlySyncCommandNames[number]> = true
const eventKindsMatch: Exact<SyncEventKind, SyncHelperEventWire['kind'] | typeof rendererOnlySyncEventKinds[number]> = true
const commandFieldsMatch: Exact<Exclude<keyof SyncCommand, RendererOnlyCommandField>, keyof SyncHelperCommandWire> = true
const eventFieldsMatch: Exact<Exclude<keyof SyncEvent, RendererOnlyEventField | MainAddedEventField>, Exclude<keyof SyncHelperEventWire, MainFoldedEventField>> = true

describe('Mac LAN helper stdio contract', () => {
  it('derives the renderer name unions from the contract', () => {
    expect([commandNamesMatch, eventKindsMatch, commandFieldsMatch, eventFieldsMatch]).toEqual([true, true, true, true])
    expect([...syncHelperCommandNames]).toEqual(Object.keys(contract.commands))
    expect([...syncHelperEventKinds]).toEqual(Object.keys(contract.events))
  })

  it('accepts every contract command and event line at the renderer bridge', () => {
    for (const line of fixtures.commands) expect(isSyncCommand(line)).toBe(true)
    for (const line of fixtures.events) expect(isSyncEvent(line)).toBe(true)
    for (const command of rendererOnlySyncCommandNames) expect(isSyncCommand({ id: 'x', command })).toBe(true)
    for (const kind of rendererOnlySyncEventKinds) expect(isSyncEvent({ kind })).toBe(true)
    expect(isSyncCommand({ id: 'x', command: 'not_a_command' })).toBe(false)
    expect(isSyncEvent({ kind: 'not_a_kind' })).toBe(false)
  })

  it('carries an optional operation id on the command envelope', () => {
    expect(contract.commandFields).toHaveProperty('op?')
    const command: SyncCommand = { id: 'c1', command: 'scan', op: 'op-1' }
    expect(isSyncCommand(command)).toBe(true)
    expect(fixtures.commands.every((line) => line.op === 'op-1')).toBe(true)
  })
})
