# Android tablet build

Android is deferred. The `android/` tree is a Capacitor project that wraps the
mobile web bundle. Nobody builds, tests or extends it today.

## Current state

- `android/` is the Capacitor Android project (`app.poutine.mobile`): minSdk 26,
  compile and target SDK 36, Kotlin 2.1.0, Gradle 8.14.3 from the checked-in wrapper.
- `MainActivity.java` registers one in-app plugin before the bridge starts:
  `PoutineVaultPlugin.kt` in `android/app/src/main/java/app/poutine/mobile/`.
- The plugin implements the vault filesystem part of the iOS `PoutineVault` contract:
  `bootstrap`, `getVaultRoot`, `getWindowIdentity`, `getDeviceKind`, `getDeviceInfo`,
  `readFile`, `readFileTail`, `readBinaryFile`, `fileExists`, `writeFile`,
  `writeBinaryFile`, `appendFile`, `deleteFile`, `moveFile`, `listFiles`,
  `listMarkdown` and `listChatFiles`.
- The vault is one fixed directory, `filesDir/PoutineVault`, inside the app's private storage.
  `bootstrap()` creates the vault folders if they are missing. Nothing is copied in:
  the vault starts empty. `chooseVault` returns no path, so there is no vault picker.
- Relative paths from JS are checked against the vault root. Writes go through a temp file.
- `bootstrap()` reports `gitBackendAvailable: false`. There is no git, sync, backup or
  archive method.
- The plugin serves no derived index reads. The device index has no Android owner
  (see READ-6 in `docs/technical-guide.md`).
- `getDeviceKind` reports `ipad` when the smallest screen width is 600 dp or more, and
  `iphone` otherwise. The tablet gets the multi-panel layout and the phone the navigation stack.
- The manifest sets `usesCleartextTraffic="true"`, so plain-http LAN Ollama URLs work.
- Speech, paper drawing, LAN sync, local inference and secure key storage have no
  Android plugin. The capability report in `src/app/platformPolicy.ts` marks them absent,
  and the UI hides what depends on them.
- The package scripts are `mobile:android:build` (mobile bundle plus `cap sync android`),
  `mobile:android:assemble` (adds `./gradlew assembleDebug`), `mobile:android:run` and
  `mobile:android:open`. The synced bundle in `android/app/src/main/assets/public` is gitignored.
- A build machine needs JDK 21, and the Android SDK (platform 36, build tools) through
  `ANDROID_HOME` or `android/local.properties`.

## Requirements

- Android work stays deferred. Do not change, build or test `android/`.
- Do not add Android code paths. A native contract or plugin method needs no Android
  implementation.
- Never run gradle against a stale web bundle: `mobile:android:build` regenerates it first.
- The web layer learns what Android can do from the capability report only, never
  from a platform name check.
- A capability returns when its owning plugin is registered, with no UI change.
- Git sync on Android is gated on the portable sync core
  (`docs/portable-sync-core-decision.md`). Devices merge locally with the shared
  deterministic conflict resolver, not JGit.
- Not met today: the vault cannot be chosen or imported, because `chooseVault` returns nothing.
- Not met today: the device index has no Android owner, so READ-6 is a known gap.
- Not met today: no git, sync, speech, drawing, local model or secure key storage.
