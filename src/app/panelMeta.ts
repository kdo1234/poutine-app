/** Panel labels and options: settings, LAN sync, sidebar footer, browser extension, calendar day menu and Mac text field behaviour. Split out of the former macIntegration.ts. */

import { consentWords } from '../domain/consents'
import { objectReferenceUrlPrefix } from '../domain/objectReferenceLinks'

export const macTextBehaviorPolicy = {
  objectName: { spellcheck: true, autoCorrect: 'on', autoCapitalize: 'sentences', smartPunctuation: true, enter: 'blur-save' },
  personFirstName: { spellcheck: false, autoCorrect: 'off', autoCapitalize: 'words', textContentType: 'givenName' },
  personLastName: { spellcheck: false, autoCorrect: 'off', autoCapitalize: 'words', textContentType: 'familyName' },
  objectId: { spellcheck: false, autoCorrect: 'off', autoCapitalize: 'none', smartPunctuation: false },
  objectSearch: { spellcheck: false, autoCorrect: 'off', enter: 'select-or-blur' },
  markdownBody: { spellcheck: true, autoCorrect: 'on', smartPunctuation: true, protectedPatterns: [objectReferenceUrlPrefix] },
  transcriptText: { spellcheck: false, autoCorrect: 'off', multiline: true },
  chatComposer: { spellcheck: true, autoCorrect: 'on', multiline: true, protectedPatterns: ['/', objectReferenceUrlPrefix] },
  promptTemplate: { spellcheck: false, autoCorrect: 'off', smartPunctuation: false, preserveWhitespace: true },
  url: { spellcheck: false, autoCorrect: 'off', smartPunctuation: false },
} as const

export type SyncPanelMeta = {
  title: string
  errorTitle: string
  description: string
  sections: {
    identity: { label: string; idLabel: string }
    pairDevice: { label: string; submitLabel: string; visibleCodeLabel: string }
    pairedDevices: { label: string; emptyLabel: string; syncLabel: string; revokeLabel: string; rotateKeyLabel: string; notifyUnpairLabel: string }
    typeCode: { label: string }
    scanQr: { label: string }
    advertise: { label: string }
    status: { label: string; emptyLabel: string }
  }
}

export const lanSyncPanelMeta: SyncPanelMeta = {
  title: 'Sync',
  errorTitle: 'Sync',
  description: 'Sync with paired nearby devices over Wi-Fi or a personal hotspot. Remote Sync (below) can also sync through a Git repository you choose.',
  sections: {
    identity: { label: 'Device name', idLabel: 'Device ID' },
    pairDevice: {
      label: 'Pair a device',
      submitLabel: 'Pair',
      visibleCodeLabel: 'Pairing Code',
    },
    pairedDevices: { label: 'Paired devices', emptyLabel: 'No paired devices', syncLabel: 'Sync', revokeLabel: 'Unpair', rotateKeyLabel: 'Rotate Key', notifyUnpairLabel: 'Send Unpair Notice' },
    typeCode: { label: 'Type Code' },
    scanQr: { label: 'Scan QR Code' },
    advertise: { label: 'Create Pairing Code' },
    status: { label: 'Events', emptyLabel: 'No sync events yet.' },
  },
}

export const calendarDayContextMenu = [
  { label: 'Open Day', action: 'openDay' as const },
  { label: 'New Task for This Day', action: 'newTask' as const },
] as const

export const settingsPanelMeta = {
  groups: {
    vault: 'Vault and backups',
    ai: 'AI and models',
    integrations: 'Integrations and agents',
    recovery: 'Recovery and diagnostics',
    appearance: 'Appearance and preferences',
    profile: 'Profile, assistant and dictation',
    security: 'Security and about',
  },
  sections: {
    vault: { label: 'Vault' },
    model: { label: 'Model', refreshLabel: 'Refresh', remoteApiLabel: 'Remote API model' },
    modelManager: {
      label: 'Model manager',
      cards: {
        active: { label: 'Active' },
        ollama: { label: 'Ollama' },
        queue: { label: 'Queue', jobsSuffix: 'active background jobs' },
      },
      lanBaseUrlNote: (host: string) => `Chat and embedding requests, including vault text, go to the Ollama at ${host} over the network, not this device. Use a machine you trust.`,
      lanSharing: 'Sharing this Mac\'s Ollama models with paired iPhones and iPads ("Ollama · model (Mac)") is off until you turn on the Share Ollama switch below. When shared, only devices you paired reach them, over the encrypted LAN sync link; Ollama itself stays on this Mac (127.0.0.1) and is never opened to the network. Prompts, including the vault text a chat sends, go to this Mac over that link.',
    },
    textRecognition: {
      label: 'Text recognition',
      description: 'Pages you photograph are read with Apple Vision. On this Mac, a local Ollama vision model can read each page a second time; when the two readings agree the Ollama text is used, and when they differ the page keeps the Vision text and asks for review.',
      enabledLabel: 'Read pages a second time with an Ollama vision model',
      enabledDetail: 'Runs in the background on this device, only on an Ollama on this device or one you approved for sending page images.',
      modelLabel: 'Ollama vision model',
      installLabel: 'Install Model',
      installing: 'Installing',
      thresholdLabel: 'Agreement needed to use the Ollama text',
      thresholdDetail: 'How alike (0.5 to 0.95, word by word) the two readings of a page must be.',
    },
    semanticSearch: {
      label: 'Semantic Search',
      description: 'Embeds vault objects with an Ollama model so search and the command palette can find similar objects, not just keyword matches.',
      modelLabel: 'Embedding model',
      disabledOptionLabel: 'Disabled',
      rebuildLabel: 'Rebuild Embeddings',
      localDetail: 'Indexes automatically while this computer is plugged in. The embedding model runs here, so everything stays on this device.',
      remoteConsentLabel: consentWords['remote-embedding'].toggle,
      remoteConsentDetail: consentWords['remote-embedding'].toggleDetail,
    },
    recoveryCenter: { label: 'Recovery center', emptyLabel: 'No errors', errorsLabel: 'File errors', actionsLabel: 'Actions' },
    appearance: { label: 'Appearance' },
    currentUser: { label: 'Current User', invalidError: 'Choose a person from this vault.' },
    systemPrompt: { label: 'System Prompt', description: 'This prompt is stored in the vault and sent as the system message for model-backed chat turns.' },
    officialExtractor: { label: 'Official Task Extractor', description: 'Rules Poutine uses to suggest tasks from transcripts and from chat Extract mode. Stored in the vault and synced. View / Edit Rules…' },
    transcript: { label: 'Speech to Text Backend', description: '', languageLabel: 'Speech to Text Language' },
  },
} as const

export const browserExtensionMeta = {
  chrome: {
    label: 'Chrome',
    installButtonLabel: 'Install Chrome Extension',
    updateButtonLabel: 'Update Chrome Extension',
    installTooltip: 'Install the Poutine Chrome Extension',
    updateTooltip: 'Update the Poutine Chrome Extension',
  },
  safari: {
    label: 'Safari',
    installButtonLabel: 'Install Safari Extension',
    updateButtonLabel: 'Update Safari Extension',
    installTooltip: 'Install the Poutine Safari Extension',
    updateTooltip: 'Update the Poutine Safari Extension',
  },
} as const

export const sidebarFooterMeta = {
  reindex: { tooltip: 'Rebuild the search index from the vault files' },
  windowPin: {
    pinnedLabel: 'Pinned',
    unpinnedLabel: 'Pin',
    pinnedAriaLabel: 'Unpin window from top',
    unpinnedAriaLabel: 'Pin window on top',
    pinnedTooltip: 'Let Poutine move behind other windows',
    unpinnedTooltip: 'Keep Poutine on top of other windows',
  },
  appMode: {
    advancedLabel: 'Advanced',
    basicLabel: 'Basic',
    advancedAriaLabel: 'Switch to basic mode',
    basicAriaLabel: 'Switch to advanced mode',
    advancedTooltip: 'Advanced mode is on',
    basicTooltip: 'Basic mode is on',
  },
  extensionNotice: {
    copyPathLabel: 'Copy manifest folder path',
  },
} as const

export function browserExtensionNoticeAriaLabel(title: string) {
  return `Dismiss ${title}`
}
