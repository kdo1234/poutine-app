# Adding a setting

A setting is one `[[setting]]` in `settings/<area>.settings.toml`. `npm run config:generate` (`scripts/generate-settings.mjs`; `npm run generated:fix` runs it and every other stale generator in one pass) refuses an unknown key and writes `settings/settings.generated.json`, `src/domain/settingTypes.generated.ts`, and, for a setting with `native` or `owner`, `ios/PoutineMobileCore/Sources/PoutineMobileCore/SettingConstants.generated.swift`. Code reads a value with `readSetting` and checks a write with `settingPatch`. Do not hand-edit the generated files.

The area name equals the file name. A vault-store key also needs a `[file]` table (path, `yaml` format, primary clock). A `[[section]]` names settings that one Settings-screen block shows. `settings/examples/everything.settings.toml` uses every attribute once and is not read by the generator.

A name in the TOML (`computedDefault`, `normalize`, `parser`, `beforeSet`, `onChange`, `labelFrom`) needs an entry in `src/domain/settings/settingRegistries.ts` (a parser is registered with `registerSettingParser` from the module that owns it). A name outside that closed list is refused.

A custom setting names a parser; the module that owns the logic registers it with `registerSettingParser` and types the key with `declare module`; the guard test imports that module.

A new key takes five things: a TOML value, a registry entry when it names code, a line in `settings/examples/everything.settings.toml` only when it adds an attribute, a test, and a row in the table below.

| Attribute | What it is | Run that sets a value |
|---|---|---|
| `key` | The setting's name. | G2-1-a |
| `store` | `app`, `session`, `device` or `vault`. | G2-1-a (`app`); G5 (`vault`) |
| `type` | `boolean`, `number`, `integer`, `text`, `enum`, `list`, `map` or `custom`. | G2-1-a; `custom` values in G3-2 |
| `default` | The value when the stored one is missing. | G2-1-a |
| `doc` | What the key is for. | G2-1-a |
| `options` | The enum's allowed values. | G2-1-a |
| `optionLabels` | Screen text for each option. | G6 |
| `optionAriaLabels` | Accessible names for each option. | G6 |
| `min`, `max` | Bounds of a number or integer. | G2-1-a (`fontScalePercent`) |
| `clamp` | A number outside the bounds is pulled in, not refused. | G2-1-a |
| `nullable` | A stored null means unset. | G3-1 |
| `itemType` | `text` or `number` for a list. | G3-1 |
| `mapKey` | What a map's keys are (`device`, `path`, `logId`, …). | G2-1-a |
| `valueType` | What a map's values are. | G2-1-a |
| `entryRequires` | Names a map record must hold as strings. | G2-1-a (`lanSyncEvents`) |
| `computedDefault` | A named function of the device, used instead of `default`. | G2-1-a (`layoutDensity`) |
| `normalize` | A named function applied before the type check. | G3-1 |
| `parser` | The named reader of a `custom` setting. | G3-2 |
| `writer` | `renderer`, `main` or `native`. Native is never written from TypeScript. | G2-1-a defaults to `renderer`; G2-2 and G4 set the others |
| `platforms` | `desktop`, `ipad`, `iphone`. Elsewhere the key reads as its default. | G2-1-a (`stayAwakeOnPower`) |
| `owner` | `swift` when Swift owns the key. Requires `writer = "native"`. Generates Swift constants. | G4 |
| `writeMode` | `whole`, `entries` or `add`. | G2-1-a (`entries` on the sync maps) |
| `removable` | A remove writes null. Requires `nullable`. | G3-1 |
| `shellState` | The shell reads this key. | G2-1-a |
| `native` | Native code reads this key. Generates Swift constants. | G2-1-a (`autoLanSyncEnabled`); G4 |
| `merge` | How a vault file merges the key. | G5 |
| `validate` | The check on a vault value. | G5 |
| `label`, `ariaLabel`, `help`, `className` | Settings-screen text and class. | G6 |
| `group`, `order` | Where and in what order the screen shows it. | G6 |
| `control` | `toggle`, `radio`, `select`, `range`, `text` or `none`. | G6 |
| `showWhen`, `disabledWhen` | `<key> == <literal>`, `<key> != <literal>`, or `platform == desktop\|mobile`. | G6 |
| `commit` | `immediate` or `blur`. | G6 |
| `labelFrom` | A named function for an option's label. | G6 |
| `beforeSet` | A named function that runs before the value is stored. | G6 |
| `onChange` | A named function that runs after the value is applied. | G2-1-a (`weekStart`) |

A `[file]` table (`path`, `format`, `primaryClock`) and a `[[section]]` (`id`, `title`, `group`, `order`, `platforms`, `keys`, `extra`) are part of the same closed shape. G5 fills the vault file; G6 and G7 fill sections.

## Vault settings

`settings/vault.settings.toml` declares one `[file]` for `settings/settings.yaml`. The `[[setting]]` blocks with `store = "vault"`, in the order they are written, are the file's key order (`format` first). `validate` names the check the vault parser keeps in code (`text`, `id`, `instant`, `boolean`, `enum`). `merge` names that key's strategy (`earliest`, `latest`, `primary`); a key with no `merge` is not a field rule. The generator writes `src/services/vaultSettingKeys.generated.ts` from that table. The vault store never defaults: a wrong-typed known key makes the whole file unreadable, unlike the other stores, which return the default. Swift `VaultIdentity.swift` stays hand-written and shares `shared/contracts/vault-identity/parser-cases.json` with the TypeScript reader.

The other synced config files (`settings/tracker-mirror.json`, `settings/people-directory.yaml`, `settings/official-task-extractor.toml`, `settings/vault-format.json`) are not in the table: a two-device edit of the first two is a whole-file conflict; recorded, not built.

## Settings by area

| Area file | Keys |
|---|---|
| `settings/display.settings.toml` | `theme`, `layoutDensity`, `fontScalePercent`, `weekStart`, `noticeTimeoutSeconds` |
| `settings/sync.settings.toml` | `autoLanSyncEnabled`, `lanTransportPrimed`, `autoLanSyncLastRunByDevice`, `lanPeerLastSeen`, `lanSyncEvents`, `syncStatusByVault`, `stayAwakeOnPower`, `remoteSyncByVault`, `bluetoothDeviceIdentity` |
| `settings/ai.settings.toml` | `ollamaBaseUrl`, `embeddingModel`, `transcriptBackend`, `transcriptLanguage`, `transcriptOnDeviceOnly`, `lanOllamaEnabled`, `selectedModel`, `usageTotals`, `ollamaModelSource` |
| `settings/notifications.settings.toml` | `notificationsEnabled`, `notificationPreviews` |
| `settings/security.settings.toml` | `lockEnabled`, `lockTimeout`, `approvedConnectOrigins` |
| `settings/learn.settings.toml` | `learnDayStartHour` |
| `settings/privacy.settings.toml` | `browserHistoryToolConsent`, `remoteEmbeddingConsentHost`, `peopleDirectoryConsentByVault` |
| `settings/backup.settings.toml` | `customBackupFolderPath`, `gitBackupSnoozedUntil` |
| `settings/integrations.settings.toml` | `browserExtensionInstalled` |
| `settings/profile.settings.toml` | `currentUserByVault` |
| `settings/vault.settings.toml` | `vaultPath`, `recentVaults`, `vaults`, `lastActiveVaultId`, and the vault file `format`, `vaultId`, `createdAt`, `name`, `systemPrompt`, `learnCourseChoice`, `sharedVault` |
| `settings/agents.settings.toml` | `codingAgentMcpServers` |
| `settings/device.settings.toml` | `ipadPowerDim` |
| `settings/session.settings.toml` | `openWindowSessionIds`, `lastFocusedWindowId`, `windows` |
