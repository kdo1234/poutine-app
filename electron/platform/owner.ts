/**
 * One caller per feature (PORT-1). Darwin gets the Mac owner. Windows gets the Windows
 * owner. Linux gets the Linux owner. Any other platform, and a missing owner, is not available.
 */
export function featureOwner<T>(platform: NodeJS.Platform, owners: { darwin?: T; win32?: T; linux?: T }): T | null {
  if (platform === 'darwin') return owners.darwin ?? null
  if (platform === 'win32') return owners.win32 ?? null
  if (platform === 'linux') return owners.linux ?? null
  return null
}
