# Secrets store (R12)

SEC-4, STORE-3, STORE-4. One desktop store and one iOS store. The renderer and the web view can save, delete and ask whether a secret exists. They never receive the bytes.

## Desktop

`electron/secretStore.ts` is the store. Ciphertext is `<userData>/<name>.secret`, encrypted with async `safeStorage` (macOS Keychain, Windows DPAPI, libsecret). Linux `basic_text` is refused. A write goes through `electron/atomicWrite.ts` `writeFileAtomic` with mode `0o600` (SC9). A torn write must not become a later `decrypt-failed`. Decrypt failure is an error, not "no key". Component-source tokens use this store and `secretDestinations`.

## iOS

`ProviderSecretStore` (`ios/PoutineMobileCore`) is the store. Bytes go through `ProviderSecretBytes`; the app adapter is `DeviceKeychain.items` (the one Keychain binding). Accounts are `apiKey_<provider>`. The item payload is the secret plus the bound origin. Keychain attributes, in `KeychainItems.swift`, are `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` and `kSecAttrSynchronizable = false`.

Anthropic binds `https://api.anthropic.com` and OpenAI binds `https://api.openai.com`. Azure must be `https` on `*.openai.azure.com` or `*.cognitiveservices.azure.com`. An OpenAI-compatible endpoint (`openaiCompatible`) must be `https`, or `http` only to strict loopback (`localhost`, 127/8, `::1`). A key is not saved without that binding.

`ProviderDirectTransport` builds the request. It adds `x-api-key` (Anthropic), `api-key` (Azure) or `Authorization: Bearer` (else), and only to a path on the bound origin. Caller headers are limited to `content-type`, `accept`, `anthropic-version` and `anthropic-beta`. `RefusingRedirectSession` returns nil from the redirect delegate, so a 302 is not loaded. The response body is buffered and capped at 8 MiB. The URLSession request timeout is 120s (the idle-stream budget). URLSession has no separate connect timeout.

`PoutineProviderPlugin` (JS name `PoutineProvider`) is the bridge. The keys screen is `ApiKeysSettings` (`src/components/ApiKeysSettings.tsx`), in Settings and on the welcome panel. `apiKeysAvailable()` is true when the platform API has `setProviderKey` and `providerKeyStatus`. The desktop store and the iOS bridge both do.

`PoutineProvider.send` is the key test (`testProviderKey`): one request and one buffered body. Chat turns do not use it. There is no router key. The standing decision is in AGENTS.md (Product Rules).
