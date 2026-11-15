import { generatedPlatformCapabilities } from '../domain/poutineRules'
import type { DeviceClass } from '../domain/deviceClass'
import { isMobileBuild } from '../domain/mobileBuild'
import { isNativePlatformAvailable, isNativePluginAvailable } from './nativePluginAvailability'

export type PlatformCapabilityName = 'speechCapture' | 'paperDrawing' | 'lanSync' | 'localInference' | 'secureKeyStorage' | 'quickCapture'
export type PlatformCapabilities = Record<PlatformCapabilityName, boolean>

/**
 * Which native Capacitor plugin owns each capability on a mobile host.
 * Capability presence is keyed to the plugin registry, so a host that ships
 * the owning plugin lights the affordance with no UI changes.
 */
const mobilePluginForCapability: Record<PlatformCapabilityName, string> = {
  speechCapture: 'PoutineSpeech',
  paperDrawing: 'PoutinePaperEditor',
  lanSync: 'PoutineLanSync',
  localInference: 'PoutineMLX',
  secureKeyStorage: 'PoutineSecurity',
  quickCapture: 'PoutineCapture',
}

/**
 * Capability report for one device class, from platform-capabilities.yaml.
 * On a native mobile host each capability also requires its plugin.
 * Non-native hosts keep the declared affordance.
 */
export function platformCapabilitiesFor(deviceClass: DeviceClass): PlatformCapabilities {
  const declared = generatedPlatformCapabilities(deviceClass)
  const nativeMobile = isMobileBuild() && isNativePlatformAvailable()
  const capabilities = {} as PlatformCapabilities
  for (const name of Object.keys(mobilePluginForCapability) as PlatformCapabilityName[]) {
    const enabled = declared[name]
    capabilities[name] = nativeMobile ? Boolean(enabled) && isNativePluginAvailable(mobilePluginForCapability[name]) : Boolean(enabled)
  }
  return capabilities
}
