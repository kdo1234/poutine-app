# Releasing Poutine

`npm run release:mac` is the local Mac and iOS release. It does not push, upload, or change `package.json`. `npm run release:mac -- --mac-only` is the same release without step 9: no iOS sync, archive or export, so it needs no Apple team for iOS. `npm run package:mac` alone builds the Mac app with no gate, tag or changelog.

The marketing version is `package.json` `version`. The build number is `git rev-list --count HEAD`. The tag is `v<version>+<build>`. Edit `package.json` when the marketing version should change. A new commit gets a new build number without a version edit. If that tag already exists, the script stops and does not rebuild.

## What the script does

1. Requires a clean tree, so the commit is already made.
2. Requires `POUTINE_HELPER_SIGN_IDENTITY` (a certificate hash or name). It does not search the Keychain and does not create a notary profile.
3. Notarizes by default. That needs `POUTINE_NOTARY_PROFILE`, the profile name from `xcrun notarytool store-credentials`. Create that profile before the script runs. The script never reads a password, an Apple ID, or a `.p8` key. A missing profile stops the script before the gate, the build, or any Apple tool. `--local` is the un-notarized build: the package step does not set notarization, even if the variable is already set.
4. Runs `scripts/heavy-run.sh npm run gate -- --all`.
5. Runs `npm run package:mac`. Signing stays in `scripts/mac-sign.mjs`. `mac.notarize` stays false, so electron-builder cannot notarize early. The after-sign finisher notarizes only when this script turned notarization on for that package step, and only after the seal.
6. Checks the signed app (`codesign --verify --deep --strict`, and the share extension version matches the host) through `scripts/mac-release-check.mjs`.
7. Requires the Claude, Codex, and Copilot programs in the signed app under `Contents/Resources/app.asar.unpacked`. There is no optional download and no "installed on demand" path.
8. Zips the app to `dist/releases/Poutine-<version>-<build>.app.zip` and keeps the last three of those zips.
9. Unless `--mac-only`, syncs and archives iOS, in that order: `npm run mobile:sync`, then `xcodebuild archive` (scheme `App`, Release, generic iOS), then `-exportArchive`. The export plist uses method `app-store-connect`, automatic signing, and destination `export`. Destination `export` is what keeps the archive on disk. The script does not upload. Upload with Xcode or Transporter.
10. Prepends a `CHANGELOG.md` section grouped by `fix:`, `feat:`, and `docs:` subjects (a scope such as `fix(ios):` counts as `fix:`). The date is the tagged commit's date in UTC. The tag is made first, then the file is committed alone as `docs: changelog for <version>+<build>`, so the tag stays on the commit that was built and the next release sees a clean tree.
11. Creates a local annotated tag `v<version>+<build>` on `HEAD` (before the changelog commit).
12. Prints `git push origin main --follow-tags` and does not run it.

## Changelog baseline

A release tag matches `v<version>+<build>`. The previous section starts at the newest of those tags.

When no release tag exists, the baseline is the newest other tag whose name does not start with `cfg-`. A `cfg-*` tag is not a release point, so it is skipped even when it is newer than every other tag. Later releases start at the previous `v<version>+<build>` tag.

## Before a build is shared

Recheck each vendor's redistribution terms for the bundled Claude, Codex, and Copilot programs before a build is shared with anyone else.

There is no auto-updater. Updating is quit, replace the app, and launch. The three zips under `dist/releases/` are the rollback copies. A newer vault opened by an older build is handled by the vault-format refusal, not by this script.

Update review, on the same pass: `npm outdated`, whether Electron is still on a supported line, outdated Swift packages, and the upstream security status of the vendored libgit2 and zlib.

## Not done here

The script does not bump the version, push, upload, create a notary profile, or install an updater.
