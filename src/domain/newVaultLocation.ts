/**
 * Where "Create Vault" puts a new vault by default (IN9): `~/Documents/Poutine`, unless iCloud
 * "Desktop & Documents" syncs Documents; then `~/Poutine`, and the first-run screen says why.
 * A folder the user picks is checked on its own (cc-14 decision 1(a)). Nothing is moved.
 */
export type NewVaultLocation = { path: string; why: 'icloud-documents' | null }

/** The first-run screen's line for why the default is not in Documents. */
export const newVaultLocationWhy: Record<NonNullable<NewVaultLocation['why']>, string> = {
  'icloud-documents': 'Your Documents folder syncs with iCloud, so the new vault goes in your home folder instead.',
}
