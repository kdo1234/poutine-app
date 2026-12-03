import { hostPlatform } from '../electron/platform/host.ts'

/** Mac helper binaries are Darwin programs. Other desktops do not build them. */
export function shouldBuildMacHelpers(platform = hostPlatform()) {
  return platform === 'darwin'
}
