export const demoVaultFixtureRoot: string
/** Copies tests/fixtures/demo-vault into an empty vault; returns the vault-relative paths written. */
export function seedDemoVault(vaultPath: string, options?: { fixtureRoot?: string }): string[]
