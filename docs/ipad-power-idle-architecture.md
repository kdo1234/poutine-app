> **Status: built.** Native `PowerDimController`, `PowerDimSettingsStore` and the
> `PoutinePowerDim` plugin live in `ios/PoutinePlugins/Sources/PoutinePlugins/`;
> the TypeScript side is `src/platform/powerDim.ts`, `src/app/usePowerDim.ts` and
> `src/app/powerDimWorkloadPolicy.ts`. Where the built names differ from this
> plan, the "as built" notes below give them.

# iPad Power Dim Architecture

This plan is for an iPad-only power saver mode whose goal is to make Poutine extremely dim while it remains open and usable. It is not an Auto-Lock feature and it is not a dark overlay feature. The useful savings come from lowering real screen brightness and reducing app work while keeping the app available on screen.

## Scope

This applies only to the iPad app/runtime. It should not change Mac or iPhone behavior.

Implementation belongs behind the mobile platform boundary:

- Native iPadOS lifecycle, brightness, and event tracking live in Swift infrastructure under the iOS app/plugin layer.
- Shared workload state is exposed to the React/TypeScript shell through a narrow mobile bridge API.
- UI components should consume capability/policy state instead of branching directly on iPad checks.
- Device-local non-synced settings expose the opt-in control. These settings must stay local to the iPad and must not sync through synced vault settings, workspace object data, or cross-device preference state.
- Keep the existing Capacitor app shape: `AppDelegate` stays `@UIApplicationMain`, `SceneDelegate` keeps creating the root window, and `PoutineBridgeViewController` remains the Capacitor bridge host. Do not introduce a custom `UIApplication` subclass or replace app entrypoint wiring for this feature.

## Power States

Use an explicit native state machine:

```text
Active -> Dimmed -> Wake -> Active
```

- `Active`: normal brightness, normal UI, normal foreground work.
- `Dimmed`: lower real display brightness, optionally enable software dimming, pause animations and expensive work.
- `Wake`: restore brightness immediately on touch/Pencil/keyboard/mouse/trackpad input, then resume work.

As built, `PowerDimState` has two cases (`active`, `dimmed`); wake is the transition back to `active`, not a third state.

The controller must remember the user's original brightness before dimming and restore it on wake, app deactivation, feature disable, and controller teardown.

## Native Controller

Create a native iPad-only `PowerDimController` owned by the iOS app infrastructure. The controller owns timers, power state, original brightness, and UIKit power APIs.

Sketch:

```swift
final class PowerDimController {
  static let shared = PowerDimController()

  private var originalBrightness: CGFloat = UIScreen.main.brightness
  private var state: PowerDimState = .active
  private var idleTimer: Timer?

  func userDidInteract() {
    restore()
    scheduleIdle()
  }

  func scheduleIdle() {
    idleTimer?.invalidate()

    let policy = PowerDimPolicy.current
    idleTimer = Timer.scheduledTimer(withTimeInterval: policy.dimAfter, repeats: false) { [weak self] _ in
      self?.enterDimmed()
    }
  }

  private func enterDimmed() {
    guard canDimNow else { scheduleIdle(); return }
    originalBrightness = UIScreen.main.brightness
    UIScreen.main.brightness = 0.03
    UIScreen.main.wantsSoftwareDimming = true
    state = .dimmed
    notifyWorkload(.dimmed)
  }

  private func restore() {
    guard state != .active else { return }
    UIScreen.main.wantsSoftwareDimming = false
    UIScreen.main.brightness = originalBrightness
    state = .active
    notifyWorkload(.active)
  }
}
```

This sketch is architecture, not final code. The production implementation must be main-thread safe, scene-aware, idempotent, and tested through injectable clocks/policies where possible.

The controller should be integrated through the existing app seams:

- `AppDelegate`: app active/inactive/background/termination lifecycle and existing key-command forwarding.
- `SceneDelegate`: scene active/inactive/foreground/background lifecycle and multi-scene checks.
- `PoutineBridgeViewController`: bridge-ready registration, native-to-web event dispatch, and optional WebView gesture/pointer observation.
- Capacitor plugin layer: explicit JS bridge methods for state and suppression leases.

Do not migrate to `TrackingApplication` or change the app entrypoint. If event coverage from these seams is incomplete, add a passive native gesture recognizer or WebView event bridge rather than changing the app shape.

## Real Brightness Policy

`UIScreen.main.brightness` is the primary display-saving mechanism. It changes actual display brightness in the `0.0...1.0` range for the main screen. iPadOS restores the user's normal brightness after device lock, but this feature should not depend on lock. Poutine must restore promptly on wake, app deactivation, feature disable, and normal teardown.

Recommended first policy:

```text
Normal power:
  dimAfter: 30s after the last user interaction
  dimBrightness: 0.03...0.08

Low Power Mode:
  dimAfter: 30s after the last user interaction
  dimBrightness: 0.03
```

As built (`PowerDimPolicy` in `PowerDimController.swift`): `dimAfter` 30 s, `dimBrightness` 0.05 normally and 0.03 in Low Power Mode.

Use `ProcessInfo.processInfo.isLowPowerModeEnabled` when choosing brightness and workload policy. Listen for Low Power Mode changes and reschedule timers if the feature is active. The first implementation must keep the 30-second inactivity threshold fixed in normal and Low Power Mode; do not expose threshold customization in v1.

Timer semantics are intentionally simple:

- The inactivity timer starts from the most recent user interaction or foreground activation.
- Any user interaction cancels the pending dim timer, restores brightness if already dimmed, and starts a fresh 30-second timer.
- Suppression leases pause dim entry; once all suppression leases release, the controller starts a fresh 30-second timer instead of immediately dimming.
- There is no second deeper-dim timer in the initial implementation.
- Timers run on the main thread. If scroll, drag, or Pencil tracking delays a timer callback because of run-loop mode, that is acceptable and should be tested; dimming should never interrupt an active gesture.

`UIScreen.main.wantsSoftwareDimming = true` can make the screen appear dimmer than the hardware minimum. It is not a real backlight power saving and may cost rendering work. Use it only after reducing real brightness, and disable it immediately on wake.

The final implementation must test software-dimming order on device. If setting `wantsSoftwareDimming` before `brightness` produces better or safer behavior on the supported iPadOS build, use that order and document it in code. The invariant is that software dimming is secondary to real brightness reduction, not a replacement for it.

Track brightness ownership explicitly:

- Record `originalBrightness` only when entering dim from `Active`.
- Observe `UIScreen.brightnessDidChangeNotification`.
- Mark app-authored brightness writes so they do not look like user changes.
- If brightness changes externally while dimmed, treat the new value as user/system intent and do not restore to a stale earlier value.
- If the user changes brightness while dimmed, stop owning the pre-dim brightness and avoid snapping back to the old value on wake.
- Always clear software dimming on wake, app deactivation, feature disable, and controller teardown.

## Auto-Lock Non-Goal

This feature should not intentionally cause Auto-Lock, force sleep, keep the display awake, or change the app's existing idle-timer policy. The goal is to dim the app while it remains foregrounded, not to guarantee that the screen stays visible indefinitely.

Rules:

- Do not set `UIApplication.shared.isIdleTimerDisabled` as part of dimming.
- Do not add idle-timer ownership to this feature.
- If some existing subsystem already controls `isIdleTimerDisabled`, preserve that behavior and do not override it from `PowerDimController`.
- If normal iPadOS Auto-Lock occurs because of existing app/system policy, treat foregrounding as a wake signal and restore brightness.
- If a future feature needs screen-off behavior, it should be a separate plan.

## Interaction Tracking

All input that indicates the user is present must reset the idle timers. Keep tracking inside the existing app shape.

Use layered tracking:

1. Native lifecycle and command seams:
   - `AppDelegate.applicationDidBecomeActive`
   - `SceneDelegate.sceneWillEnterForeground`
   - existing `AppDelegate.keyCommands`
2. Passive native interaction observation:
   - Install a `UIGestureRecognizer` on the active window/root view or Capacitor WebView with `cancelsTouchesInView = false` and simultaneous recognition enabled.
   - Observe Pencil/finger touch begin and move phases through that recognizer where UIKit exposes them.
   - Add targeted observation in native surfaces that already own high-frequency input, such as PencilKit/page editing.
3. WebView backup observation:
   - Use a TypeScript/mobile bridge listener for `pointerdown`, `pointermove`, `keydown`, `wheel`, scroll, focus, and composition start/end.
   - Throttle these signals before calling native `powerDim.userDidInteract()` so normal interaction does not spam the bridge.

The controller should treat these as wake/interaction signals:

- finger touch began or moved
- Apple Pencil touch began or moved
- keyboard input
- mouse/trackpad input
- scroll and drag interaction
- app becoming active

For wake correctness, native gesture observation should restore brightness as early as possible and never consume the gesture. WebView backup events will restore after the WebView receives the event; that is acceptable as a fallback but should not be the only wake path for Pencil/touch.

If iPadOS Auto-Lock happens because of normal system settings or some existing app policy, Poutine cannot receive the first touch inside the app. The user must wake/unlock through iPadOS first; after foregrounding, the controller restores brightness and resumes normal work.

## Suppression Rules

Do not dim while active user-visible work is in progress. The controller should support suppression leases with reasons, not one global boolean. A suppression lease delays `Dimmed` until released or expired.

Initial suppression reasons:

- active Apple Pencil drawing
- active scroll/drag momentum
- text entry or keyboard composition
- video playback
- foreground recording or live transcription only while visible in a screen the user is expected to watch
- user-opened visible sync/progress flow
- visible model inference progress that the user explicitly started and is monitoring
- external display, Stage Manager, or multi-scene contexts where changing `UIScreen.main.brightness` may surprise the user

Suppression leases must be observable in diagnostics so future battery bugs can show why the app did not dim.

Every lease needs:

- unique token
- owner
- reason
- created timestamp
- optional timeout
- automatic expiration for known transient reasons
- explicit release path
- diagnostic event on acquire, release, and timeout

Initial hard-disable rules:

- non-iPad device idiom
- external display connected
- more than one foreground-active scene
- Stage Manager or multi-window context until device testing proves brightness changes are unsurprising
- app running as Mac Catalyst or any Mac-compatible shell

Specific suppression decisions:

- Recording/transcription: suppress dimming only while there is active foreground capture or live transcription UI that the user is expected to watch. Passive/background transcript processing should continue safely under dimmed policy and should not block dimming.
- Sync: suppress dimming only for visible, user-opened sync progress. Background LAN/Bluetooth sync should continue safely if possible, but it should not keep the screen bright.
- Native page/Pencil editor: native PencilKit owns its own leases for active Pencil strokes, eraser/selection gestures, row resize, and scroll momentum. Release drawing leases shortly after input ends, with timeout fallback so a leaked gesture cannot keep dimming disabled.
- Handwriting recognition: suppress dimming only when recognition progress is visible and useful to the user. Background recognition should continue or throttle under dimmed policy.
- MLX/model inference: do not suppress dimming for the whole inference by default. Suppress only while a visible user-started progress screen is being monitored; otherwise continue or throttle under dimmed workload policy.

## Workload Throttling

Brightness alone is insufficient. `Dimmed` must also reduce work in the app.

At `Dimmed`:

- stop or throttle `CADisplayLink`
- pause SwiftUI/React animation loops where possible
- pause nonessential timers
- reduce polling cadence
- pause nonessential layout invalidation
- throttle WebView or editor background updates
- avoid background index refresh unless it is completing a user-initiated write

On `Wake`:

- restore brightness
- notify the JS shell to resume normal work
- reschedule idle timers
- coalesce any deferred refreshes rather than stampeding every subsystem at once

Initial implementation should not try to pause every subsystem in one pass. Start with measurable high-impact owners: animation/display loops, polling timers, transcript/model work, and page/Pencil render loops. Add remaining owners through the same policy API after profiling.

## Bridge Contract

Add one mobile bridge surface for power-dim state:

```ts
type IPadPowerDimState = 'active' | 'dimmed'

type IPadPowerDimEvent = {
  state: IPadPowerDimState
  lowPowerMode: boolean
  dimAfterMs: number
  suppressionReasons: string[]
  brightnessManaged: boolean
  availability: IPadPowerDimAvailability
}

type IPadPowerDimAvailability = {
  available: boolean
  reason?: 'not-ipad' | 'external-display' | 'multi-scene' | 'stage-manager' | 'mac-shell'
}

type IPadPowerDimSettings = {
  enabled: boolean
  pauseWhileDrawingOrRecording: boolean
}
```

The React shell should consume this through platform infrastructure, not direct component calls into native APIs.

Needed bridge actions:

- `powerDim.getState()`
- `powerDim.subscribe(listener)`
- `powerDim.userDidInteract()` only if a WebView event is needed as a backup signal
- `powerDim.acquireSuppression(reason)`
- `powerDim.releaseSuppression(token)`

As built, the `PoutinePowerDim` plugin methods are `getState`, `getSettings`, `settingsWritten`, `userDidInteract`, `acquireSuppression({ reason, owner })` and `releaseSuppression({ token })`, wrapped in `src/platform/powerDim.ts` as `getPowerDimState`, `getPowerDimSettings`, `notifyPowerDimSettingsWritten`, `notifyPowerDimInteraction`, `acquirePowerDimSuppression`, `releasePowerDimSuppression`, `onPowerDimStateChanged`, `onPowerDimSettingsChanged` and `onPowerDimSettingsChangeRequested`. The plugin emits `stateChanged`, `settingsChanged` and `settingsChangeRequested`.

Native remains the source of truth for brightness, timers, and UIKit input. TypeScript is responsible for throttling app workloads after native announces state changes.

Device-local setting access should be part of the same bridge family:

- Store the enabled flag and pause preference in `settings/app-settings.json` under an `ipadPowerDim` object, matching the existing ignored Poutine local settings-file boundary used for other device-local preferences.
- Do not use synced vault settings such as `settings/settings.yaml`, workspace objects, shared metadata, or `UserDefaults` for this feature.
- Expose explicit bridge actions for `powerDim.getSettings()`, `powerDim.settingsWritten()` and the `settingsChanged` / `settingsChangeRequested` events so React and native paper UI observe the same settings-file-backed value.
- Add one `PowerDimSettingsStore` owner for the `settings/app-settings.json` `ipadPowerDim` object. React and native PencilKit should not each parse and write the file independently.
- Native `PoutinePowerDim` only reads `settings/app-settings.json`; the web view's settings writer is its one writer (`writePowerDimSettings` saves the `ipadPowerDim` entries, then calls `settingsWritten`). A native surface that wants a change emits `settingsChangeRequested` and the web view saves it. `src/tests/appSettingsSingleWriterGuard.test.ts` refuses a second Swift writer.
- `writePowerDimSettings(patch)` sets only the patched `ipadPowerDim` entries and preserves every unrelated key in `settings/app-settings.json`.
- Device-local means non-synced by Poutine/Git. It is acceptable that a manual Finder/Files copy of the whole vault folder may copy ignored local files; the feature does not promise non-copyable storage.

Settings JSON shape:

```json
{
  "ipadPowerDim": {
    "enabled": false,
    "pauseWhileDrawingOrRecording": true
  }
}
```

## Workload Owners

Each expensive subsystem should expose a narrow pause/resume or policy input. Do not make the power controller import feature modules directly.

Initial owners to audit:

- transcript recording and live transcription
- MLX/mobile model manager and model download/inference progress
- Bluetooth/LAN sync polling and progress UI
- SQLite reindex and scoped index refresh
- page/Pencil canvas render loops and handwriting recognition
- chat streaming/model queues
- markdown editor and WebView update loops
- timers in app side effects and polling hooks

The first implementation can start with a small set of high-impact owners, but the architecture must make remaining owners easy to add without special cases.

Add one `PowerDimWorkloadPolicy` service in TypeScript (built as the `powerDimWorkloadPolicy` singleton, a `PowerDimWorkloadPolicyStore`, in `src/app/powerDimWorkloadPolicy.ts`). The native bridge emits `active | dimmed`; the policy service fans that out to workload owners. Feature code should subscribe to this service or expose owner adapters to it, rather than scattering direct `powerDim` checks across components.

## Settings And UX

First version should be behind an iPad-only setting, not default-on. Brightness changes are visible and can feel surprising even when technically correct, so the user must have a clear local toggle.

The user needs an easy on/off control in the surfaces where battery-saving matters:

- Left menu bar: show an iPad-only Power Dim toggle near other local app/device controls.
- Paper drawing page: show the same iPad-only toggle in the drawing controls so a Pencil user can disable or enable dimming without leaving the paper.
- Hide both toggles on Mac, iPhone, and browser.
- In iPad contexts where the native feature is hard-disabled, show the toggle disabled with a short reason instead of hiding it.

The toggle must be device-local and non-synced. Do not persist it into synced vault settings, workspace objects, synced user settings, or shared app metadata. Store it through the existing Poutine local settings-file boundary, and expose only the current device's setting through the bridge.

Control ownership:

- Left menu bar toggle uses the documented sidebar/menu primitive path; do not add a bespoke sidebar control. As built, `SidebarActionButton` is still a planned primitive in `docs/ui-component-strategy.md`, so the toggle is an inline icon button in `src/app/Sidebar.tsx`, shown when `platform.sidebar.showIPadPowerDimToggle` (`src/app/platformPolicy.ts`) is set.
- Paper drawing toggle lives in the native PencilKit toolbar because the drawing editor is a full native screen, not a React component.
- Both toggles call the same local settings-file-backed API and reflect changes from the same source of truth through the settings-changed event.

Device-local non-synced settings should be simple:

- Enable iPad Power Dim
- Pause dimming while drawing or recording

Do not expose `Dim after` in v1. The inactivity delay is fixed at 30 seconds.

`Pause dimming while drawing or recording` means the controller delays entering `Dimmed` during active drawing or visible recording/transcription. It does not disable drawing, recording, or transcription.

Avoid adding an overlay as the main UX. A subtle status/debug indicator is acceptable during development, but production should feel automatic.

If brightness changes unexpectedly, users need a clear setting to disable the feature.

## Diagnostics

Add structured diagnostics, not raw paths/content:

- state transitions
- power-dim policy values used
- Low Power Mode changes
- suppression lease acquire/release
- brightness restore failures
- app active/inactive transitions
- any unexpected `isIdleTimerDisabled` changes observed while the feature is active
- hard-disable reasons
- externally changed brightness while dimmed

Native Swift logs must use `PoutineNativeLogger` from `PoutineSyncCore`. Renderer/mobile TypeScript logs use `src/services/logger.ts`.

## Edge Cases

Handle these explicitly:

- app resigns active while dimmed: restore brightness or rely on lock restore, then record state
- app becomes active after system restored brightness: reset `originalBrightness`
- external display connected: disable real brightness changes in the initial implementation
- multiple scenes/windows: disable real brightness changes unless exactly one foreground-active iPad scene owns the controller
- Stage Manager: disable real brightness changes in the initial implementation
- user changes brightness while dimmed: avoid restoring to stale values if the system/user changed brightness intentionally
- crash while dimmed: iPadOS lock restore helps, but the app should restore during normal lifecycle exits
- Reduce Motion / accessibility settings: do not rely on animation-only state hints

## Implementation Slices

Optimize for throughput by delivering native state first, then workload owners.

1. Native shell and diagnostics only
   - Add `PowerDimController`, injectable policy/clock seams, and typed diagnostics.
   - Gate it to iPad only.
   - Track app active/inactive and Low Power Mode.
   - Emit would-enter/would-exit transition diagnostics without changing brightness or workloads.
   - Add and register the Capacitor-facing `PoutinePowerDim` bridge/plugin surface with state/settings methods stubbed behind iPad-only availability.
   - Add `PowerDimSettingsStore` for `settings/app-settings.json` key `ipadPowerDim`, including patch/merge writes that preserve unrelated app settings.

2. Input tracking
   - Keep `@UIApplicationMain`, `AppDelegate`, `SceneDelegate`, and `PoutineBridgeViewController` unchanged as the app shape.
   - Add passive native gesture observation on the active window/root view or WebView.
   - Add WebView backup interaction events through the bridge.
   - Reset idle on touch, Pencil, pointer, keyboard, scroll, and app activation without consuming events.

3. Brightness and dim policy
   - Implement `Active`, `Dimmed`, and `Wake`.
   - Dim after 30 seconds of inactivity, measured from the last user interaction or foreground activation.
   - Apply real `UIScreen.main.brightness` reduction plus optional software dimming using the order proven on device.
   - Test software-dimming ordering on device and document the final order.
   - Do not set `UIApplication.shared.isIdleTimerDisabled` from the power-dim controller.
   - Restore safely on wake and lifecycle changes.
   - Observe brightness changes and avoid stale restore when the user/system changes brightness while dimmed.

4. Suppression leases
   - Add native lease API and diagnostics.
   - Wire active drawing, text entry, scroll/drag momentum, visible sync/progress, and recording/inference suppression where those signals already exist.
   - Add timeouts so leaked leases do not defeat power saving.

5. Bridge and TypeScript workload throttling
   - Expose power-dim state through one mobile bridge adapter.
   - Add native bridge actions for local settings-file-backed `getSettings`, `settingsWritten`, and the settings events.
   - Add a TypeScript power-dim policy service.
   - In the first workload slice, wire only the shared policy service plus page/Pencil render loops and polling/timer owners.
   - Leave MLX and transcript throttling for a follow-up slice unless the owner APIs are already localized and low-risk.

6. Settings and final guardrails
   - Add the iPad-only setting through the existing non-synced Poutine local settings-file boundary.
   - Add the iPad-only left menu bar toggle through the shared sidebar/menu primitive path.
   - Add the iPad-only paper drawing page toggle to the native PencilKit toolbar.
   - Ensure the toggles are hidden on Mac, iPhone, and browser.
   - Ensure hard-disabled iPad contexts show a disabled toggle with a short reason.
   - Add troubleshooting diagnostics.
   - Ensure Mac and iPhone behavior remains unchanged.

## Verification

Unit tests:

- policy values for normal and Low Power Mode
- 30-second inactivity timer restart behavior
- suppression release starts a fresh 30-second timer instead of immediately dimming
- no v1 `Dim after` setting or threshold customization
- main-thread timer behavior during scroll, drag, and Pencil tracking
- state transition ordering
- suppression lease behavior
- lifecycle restore behavior
- bridge event shape
- bridge settings read/write shape
- settings-changed event keeps the React left menu and native PencilKit toolbar synchronized
- `settings/app-settings.json` stores the `ipadPowerDim` key and no other persistence path is introduced
- `writePowerDimSettings(patch)` preserves unrelated keys in `settings/app-settings.json`
- TypeScript workload policy dispatch
- brightness owner tracking when user/system brightness changes
- no `isIdleTimerDisabled` writes from `PowerDimController`
- local setting read/write behavior does not touch synced vault settings, workspace object, shared metadata, or `UserDefaults` persistence
- recording/transcription, sync, page/Pencil, handwriting recognition, and MLX suppression decisions

Integration tests:

- iPad app enters `Dimmed` after 30 seconds of inactivity
- first touch/Pencil event wakes and restores brightness
- text entry/drawing/scroll momentum suppresses dimming
- Low Power Mode uses the lower brightness and more conservative workload policy without changing the 30-second inactivity threshold
- non-iPad platforms never call brightness APIs
- `PowerDimController` does not change `isIdleTimerDisabled`
- external display, multi-scene, and Stage Manager contexts do not change brightness in the initial implementation
- left menu bar toggle appears only on eligible iPad contexts and updates the local non-synced setting
- paper drawing page toggle appears only on eligible iPad contexts and updates the same local non-synced setting
- Mac and iPhone never render the Power Dim toggles
- hard-disabled iPad contexts render a disabled toggle with a short reason
- hard-disabled reason shape is shared by native and React surfaces
- native PencilKit toolbar toggle and React left menu toggle stay in sync through the same native setting
- background sync, background transcript processing, and non-visible MLX inference do not suppress dimming

Simulator checks:

- iPad simulator can exercise `PoutinePowerDim` registration, bridge method shape, local setting read/write, settings-changed events, availability reasons, React toggle rendering, native PencilKit toolbar toggle plumbing, and state-machine transitions with injectable brightness/timer seams.
- Simulator checks are required before physical-device verification, but they cannot prove real brightness changes or power savings.

Manual/device checks:

- confirm real brightness changes, not just overlay dimming
- confirm real brightness behavior on a physical iPad; simulator verification is not sufficient for final acceptance
- confirm the app stays visible and very dim in `Dimmed` while normal app/system policy keeps the screen on
- confirm the feature does not trigger Auto-Lock and does not prevent normal Auto-Lock from existing app/system policy
- confirm brightness is restored after wake, app switch, lock/unlock, and feature disable
- confirm external display and Stage Manager behavior before enabling there
- confirm no app-entrypoint migration occurred and Capacitor startup remains unchanged
- confirm the left menu bar and paper drawing page toggles control the same local non-synced iPad setting
- confirm the setting is ignored by vault sync/Git and does not follow the user account to another device through sync
- profile CPU/GPU/network activity before and after idle with Instruments

Final acceptance requires a physical iPad run that proves real brightness changes, wake restore, and no intentional Auto-Lock behavior. Simulator-only verification is insufficient to complete the feature.

## Resolved Decisions

- Foreground recording/transcription suppresses dimming only when visible and user-monitored.
- Sync suppresses dimming only for visible, user-opened progress; background sync does not block dimming.
- Native PencilKit owns drawing leases for active strokes, eraser/selection gestures, row resize, and scroll momentum, with timeout fallback.
- Handwriting recognition suppresses dimming only for visible progress.
- MLX/model inference suppresses dimming only while visible user-started progress is being monitored; otherwise it continues or throttles under dimmed policy.
- The setting is device-local and stored in `settings/app-settings.json` under `ipadPowerDim`, not `UserDefaults` or synced vault settings.
- The paper drawing toggle is native, because the paper editor is a full native PencilKit screen.
- The left menu toggle uses the shared sidebar/menu primitive path.
- TypeScript workload throttling goes through one `PowerDimWorkloadPolicy` fanout service.
- React and native PencilKit stay synchronized through one `PowerDimSettingsStore` plus a settings-changed event.

Default recommendation: ship behind the iPad-only local non-synced setting first, collect diagnostics on suppression reasons and transition timing, then decide whether it should ever become default-on.
