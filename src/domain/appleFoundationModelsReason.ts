/** Why Apple's on-device model is unavailable: mirrors FoundationModelsUnavailableReason.wireKey (the iOS plugin's `reason`, the Mac helper's `code`). */
const appleFoundationModelsUnavailableReasons = ['deviceNotEligible', 'appleIntelligenceNotEnabled', 'modelNotReady'] as const

export type AppleFoundationModelsUnavailableReason = typeof appleFoundationModelsUnavailableReasons[number]

export function isAppleFoundationModelsUnavailableReason(reason: unknown): reason is AppleFoundationModelsUnavailableReason {
  return (appleFoundationModelsUnavailableReasons as readonly unknown[]).includes(reason)
}
