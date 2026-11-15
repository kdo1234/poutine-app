import { restoreContract } from './restoreContract.generated'

/**
 * Backup names, the Mac's and the web view's (Swift reads the same suffixes from
 * RestoreContract.generated.swift): "<stem>.tgz" or "<stem>.tgz.enc" unpacks to
 * "<stem>.unpacked" (shared/restore-contract.json).
 */
const { plainArchiveSuffix, encryptedArchiveSuffix, unpackedSuffix } = restoreContract
const backupNameSuffixes = [plainArchiveSuffix, encryptedArchiveSuffix, unpackedSuffix] as const

/** A plain `.tgz` or a password-protected `.tgz.enc` backup (SY9). */
export function isGitRepoArchiveName(name: string) {
  return name.endsWith(plainArchiveSuffix) || isEncryptedGitRepoArchiveName(name)
}

export function isEncryptedGitRepoArchiveName(name: string) {
  return name.endsWith(encryptedArchiveSuffix)
}

export function isGitRepoUnpackedBackupName(name: string) {
  return name.endsWith(unpackedSuffix)
}

/** The suffix of `isGitRepoArchiveName` or `isGitRepoUnpackedBackupName`, or ''. */
export function gitRepoBackupNameSuffix(name: string) {
  return [encryptedArchiveSuffix, plainArchiveSuffix, unpackedSuffix].find((suffix) => name.endsWith(suffix)) ?? ''
}

/** `<stem>.tgz` and `<stem>.tgz.enc` both unpack to `<stem>.unpacked`. */
export function gitRepoArchiveExtractName(archiveName: string) {
  return `${archiveName.slice(0, archiveName.length - gitRepoBackupNameSuffix(archiveName).length)}${unpackedSuffix}`
}

/**
 * The stem of a new backup: `base`, else `base-2`, `base-3`, ..., the first one no backup name
 * of any kind (plain, encrypted or unpack) holds, so two backups made in one second never share
 * an unpack. `exists` gets a full name.
 */
export function nextFreeGitRepoBackupStem(base: string, exists: (name: string) => boolean) {
  const taken = (stem: string) => backupNameSuffixes.some((suffix) => exists(`${stem}${suffix}`))
  let stem = base
  for (let index = 2; taken(stem); index += 1) stem = `${base}-${index}`
  return stem
}
