import { existsSync, mkdirSync } from 'node:fs'
import type { NewVaultLocation } from '../src/domain/newVaultLocation'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Desktop "Create vault" flow. The main process decides where the folder goes
 * — the default (~/Documents/Poutine; ~/Poutine when iCloud syncs Documents, IN9) or inside a folder the user picked in a
 * native dialog — so a renderer can never create or grant an arbitrary path.
 *
 * This is the one place a vault folder is made (SE2): opening a vault whose folder is gone
 * refuses (`vault:watch` answers `missing`) and never re-creates it.
 */

const defaultVaultFolderName = 'Poutine'
const maxVaultNameAttempts = 100

export type CreateVaultRequest = { location: 'default' | 'choose' }
/** A cancelled pick is an outcome; a failure to create the folder rejects (R14). */
export type CreateVaultResult = { ok: true; path: string } | { ok: false; reason: 'cancelled' }

export type VaultCreatorDeps = {
  documentsPath: () => string
  homePath: () => string
  /** Test seam for the iCloud check (default: the file system). */
  exists?: (path: string) => boolean
  /** Shows a native folder picker; resolves the chosen parent folder or null on cancel. */
  chooseParentFolder: (defaultPath: string) => Promise<string | null>
  /**
   * Asks before a vault is made in `parent` (default or chosen) when that is a cloud
   * provider's folder (SD2: `~/Documents` with iCloud "Desktop & Documents" on); false cancels.
   */
  confirmParentFolder: (parent: string) => Promise<boolean>
  /** Grants the new folder as a trusted vault root (same as picking it in the vault chooser). */
  allowVaultRoot: (root: string) => void
}

async function isAvailableFolder(path: string): Promise<boolean> {
  // best-effort: a path that cannot be stated is treated as free so creation tries it
  const info = await stat(path).catch(() => null)
  if (!info) return true
  if (!info.isDirectory()) return false
  const entries = await readdir(path)
  return entries.filter((name) => name !== '.DS_Store').length === 0
}

/** First of `<parent>/Poutine`, `<parent>/Poutine 2`, … that is missing or an empty folder. */
export async function resolveNewVaultPath(parentDir: string): Promise<string> {
  for (let attempt = 1; attempt <= maxVaultNameAttempts; attempt += 1) {
    const candidate = join(parentDir, attempt === 1 ? defaultVaultFolderName : `${defaultVaultFolderName} ${attempt}`)
    if (await isAvailableFolder(candidate)) return candidate
  }
  throw new Error(`No free "${defaultVaultFolderName}" folder name in ${parentDir}.`)
}

/** A vault folder the app's launch arguments name (`--vault`): made when it is not there yet. */
export function createVaultFolderSync(path: string): void {
  mkdirSync(path, { recursive: true })
}

/** The folder iCloud "Desktop & Documents" syncs Documents into, when it is on. */
export function iCloudDocumentsPath(home: string): string {
  return join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'Documents')
}

export function createVaultCreator(deps: VaultCreatorDeps) {
  /** Documents, unless iCloud syncs it (a git vault there would be synced with no warning): then the home folder (IN9). */
  function defaultParent(): { parent: string; why: NewVaultLocation['why'] } {
    const iCloudDocuments = (deps.exists ?? existsSync)(iCloudDocumentsPath(deps.homePath()))
    return iCloudDocuments ? { parent: deps.homePath(), why: 'icloud-documents' } : { parent: deps.documentsPath(), why: null }
  }

  async function defaultNewVaultLocation(): Promise<NewVaultLocation> {
    const { parent, why } = defaultParent()
    return { path: await resolveNewVaultPath(parent), why }
  }

  async function createVault(request: CreateVaultRequest): Promise<CreateVaultResult> {
    let parentDir = defaultParent().parent
    if (request?.location === 'choose') {
      const chosen = await deps.chooseParentFolder(parentDir)
      if (!chosen) return { ok: false, reason: 'cancelled' }
      parentDir = chosen
    }
    if (!(await deps.confirmParentFolder(parentDir))) return { ok: false, reason: 'cancelled' }
    const path = await resolveNewVaultPath(parentDir)
    await mkdir(path, { recursive: true })
    deps.allowVaultRoot(path)
    return { ok: true, path }
  }

  return { defaultNewVaultLocation, createVault }
}
