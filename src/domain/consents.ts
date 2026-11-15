/**
 * R21: the one consent owner. Each thing Poutine sends off this device only with the person's
 * explicit yes is a consent kind here, with its words, its device-local app-settings key and
 * the rule that reads it. Nothing else names a consent key (concern `consent-owner`); the
 * renderer reads and writes them only through src/services/consentStore.ts, and the Electron
 * main process reads them with the readers below.
 *
 * - browser-history: the `query_browser_history` tool may search this device's in-app browser
 *   history (B7). Off unless the stored value is exactly true.
 * - remote-embedding: vault text and typed search queries may go to the embedding Ollama on
 *   another machine (J6-1). Consent names the host, so pointing the URL elsewhere asks again;
 *   this device's own Ollama needs none.
 * - people-directory: email addresses may go to a vault's people directory origin (H2), per
 *   vault and per origin.
 *
 * Consents are device-local and never sync: another device's yes is not this device's.
 */
import { urlHost } from './loopbackUrl'
import { readSetting } from './settings/readSetting'

export const consentKinds = ['browser-history', 'remote-embedding', 'people-directory'] as const

export type ConsentKind = (typeof consentKinds)[number]

/** The device-local app setting each consent is stored in. */
export const consentSettingKeys = {
  'browser-history': 'browserHistoryToolConsent',
  'remote-embedding': 'remoteEmbeddingConsentHost',
  'people-directory': 'peopleDirectoryConsentByVault',
} as const satisfies Record<ConsentKind, string>

type Settings = Record<string, unknown> | null | undefined

export function browserHistoryConsented(settings: Settings): boolean {
  return readSetting(settings, 'browserHistoryToolConsent')
}

/** The host (`name:port`) the person allowed to receive vault text for embedding, else null. */
export function remoteEmbeddingConsentHost(settings: Settings): string | null {
  return readSetting(settings, 'remoteEmbeddingConsentHost')
}

/** Every vault's consented people directory origins. */
export function peopleDirectoryConsentMap(settings: Settings): Record<string, string[]> {
  const map = readSetting(settings, 'peopleDirectoryConsentByVault')
  return Object.fromEntries(Object.entries(map).map(([vault, origins]) => [vault, [...origins]]))
}

/** Origins this device agreed to send email addresses to for the vault. */
export function peopleDirectoryConsentedOrigins(settings: Settings, vaultKey: string): string[] {
  return peopleDirectoryConsentMap(settings)[vaultKey] ?? []
}

/**
 * App settings that record this device's yes for one vault's people directory.
 * A profile seed spreads this. It does not name the key itself.
 */
export function peopleDirectoryConsentSettings(
  vaultKey: string,
  origins: readonly string[],
): Record<string, Record<string, readonly string[]>> {
  return { [consentSettingKeys['people-directory']]: { [vaultKey]: origins } }
}

/** Host label (`name:port`) of the embedding Ollama and whether it is this device. */
type EmbeddingHost = { host: string; loopback: boolean }

export type EmbeddingTarget = EmbeddingHost & { consented: boolean }

/**
 * The one rule for sending vault text to the embedding Ollama, for background indexing and for
 * every typed search query alike. Unparseable URLs count as remote.
 */
export function embeddingTarget(ollamaBaseUrl: string, remoteConsentHost: string | null): EmbeddingTarget {
  const target = urlHost(ollamaBaseUrl)
  return { ...target, consented: target.loopback || remoteConsentHost === target.host }
}

/** The question a consent asks before anything is sent, in the platform confirm's shape. */
export type ConsentPrompt = { title: string; message: string; confirmTitle: string; cancelTitle: string }

/** Every consent's words. A screen, a refusal or a status line takes its text from here. */
export const consentWords = {
  'browser-history': {
    heading: 'Browser history in chat',
    intro: 'Lets the assistant search your in-app browsing history to answer questions. Off by default, so it is never sent anywhere.',
    toggle: 'Let the assistant search browser history',
    toggleDetail: 'Off by default. When on, Anthropic, OpenAI, Azure, an OpenAI-compatible endpoint, Ollama, desktop MLX, Claude Code, Copilot, and Codex can search this device\'s page titles and urls. On-device MLX has no tool channel.',
    refusal: 'Browser history access requires consent in Settings.',
  },
  'remote-embedding': {
    toggle: (host: string) => `Send vault text to ${host} for embedding`,
    toggleDetail: 'The embedding Ollama runs on another machine, so vault text leaves this device. Background indexing and search queries by meaning wait for this; background indexing runs only while this computer is plugged in.',
    waiting: (embedded: number, total: number) => `Waiting for your consent to send vault text to this Ollama host: ${embedded} of ${total} objects embedded.`,
  },
  'people-directory': {
    prompt: (host: string): ConsentPrompt => ({
      title: `Send email addresses to ${host}?`,
      message: `When you enter a person's email, this device sends that address to ${host} to fill in their name, title, organization and phone. Nothing is sent anywhere else, and only when an email is entered.`,
      confirmTitle: 'Allow lookups',
      cancelTitle: 'Cancel',
    }),
    granted: (host: string) => `This device may send email addresses to ${host}.`,
    notGranted: (host: string) => `This device has not allowed sending email addresses to ${host} yet; you are asked first.`,
    refusal: (host: string) => `Allow this device to send email addresses to ${host} first.`,
    testRefused: (host: string) => `No lookup sent — this device has not allowed ${host}.`,
    perDevice: 'Applies to everyone using this vault; each device still needs its own consent and token.',
  },
} as const
