import PoutineWatchCore
import SwiftUI
import WatchKit

@main
struct WatchQuickCaptureApp: App {
  @StateObject private var controller = WatchCaptureController.shared

  var body: some Scene {
    WindowGroup {
      WatchCaptureRootView(controller: controller, listening: controller.listening)
        .onOpenURL { controller.handle($0) }
        .task {
          #if DEBUG
          controller.handleDebugLaunchArguments()
          #endif
        }
    }
    .backgroundTask(.watchConnectivity) {
      await WatchCaptureController.shared.drainWatchConnectivity()
    }
  }
}

/// Opens straight onto the big Record button (Double Tap starts/stops it), with
/// a text field for Scribble / dictation and the per-capture status list below.
/// While a Learn walk plays on the iPhone it opens on the Listening screen
/// instead (pushed on top, so Back is the Record screen), and the headphones
/// button in the corner reaches it in one tap.
struct WatchCaptureRootView: View {
  @ObservedObject var controller: WatchCaptureController
  @ObservedObject var listening: WatchListeningController
  @State private var draft = ""
  @Environment(\.scenePhase) private var scenePhase
  @State private var wasInBackground = false

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 10) {
          // One primary action per screen: Double Tap belongs to play / pause while Listening shows.
          WatchRecordButton(controller: controller, doubleTapEnabled: !listening.isShown)
          if let message = controller.message, !message.isEmpty {
            Text(message)
              .font(.footnote)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
              .accessibilityIdentifier("watchCaptureMessage")
          }
          if !controller.isRecording {
            TextField("Type or dictate", text: $draft)
              .submitLabel(.done)
              .onSubmit {
                controller.saveText(draft)
                draft = ""
              }
              .accessibilityIdentifier("watchCaptureTextField")
          }
          if !controller.items.isEmpty {
            WatchCaptureList(controller: controller)
          }
        }
      }
      .navigationTitle("Poutine")
      .toolbar {
        if listening.screen.isWalkActive {
          ToolbarItem(placement: .topBarTrailing) {
            Button {
              listening.open(resume: false)
            } label: {
              Image(systemName: "headphones")
            }
            .accessibilityLabel("Listening")
            .accessibilityIdentifier("watchListeningOpenButton")
          }
        }
      }
      .navigationDestination(isPresented: $listening.isShown) {
        WatchListeningView(controller: listening)
      }
      .sheet(isPresented: $controller.showsTextEntry) {
        WatchTextEntrySheet { text in controller.saveText(text) }
      }
    }
    .onAppear { listening.armAutoOpen() }
    .onChange(of: scenePhase) { _, phase in
      // Back from the background (not a wrist raise mid-capture): a walk in progress opens Listening.
      if phase == .background { wasInBackground = true }
      if phase == .active, wasInBackground, !controller.isRecording, !controller.showsTextEntry {
        wasInBackground = false
        listening.armAutoOpen()
      }
    }
  }
}

struct WatchRecordButton: View {
  @ObservedObject var controller: WatchCaptureController
  var doubleTapEnabled = true
  @ScaledMetric(relativeTo: .title3) private var glyphScale: CGFloat = 1

  var body: some View {
    // Sized from the screen so the 40 mm SE and the 49 mm Ultra both get a big target.
    let diameter = min(WKInterfaceDeviceScreen.width, WKInterfaceDeviceScreen.height) * 0.62
    VStack(spacing: 4) {
      Button {
        controller.toggleRecording()
      } label: {
        ZStack {
          Circle()
            .fill(controller.isRecording ? Color.red : Color.accentColor)
          Image(systemName: controller.isRecording ? "stop.fill" : "mic.fill")
            .font(.system(size: WatchGlyphSize.points(diameter: diameter, fraction: 0.36, typeScale: glyphScale), weight: .semibold))
            .foregroundStyle(.white)
        }
        .frame(width: diameter, height: diameter)
      }
      .buttonStyle(.plain)
      .handGestureShortcut(.primaryAction, isEnabled: doubleTapEnabled)
      .accessibilityLabel(controller.isRecording ? "Stop recording" : "Record")
      .accessibilityIdentifier("watchCaptureRecordButton")

      Text(controller.isRecording ? Self.format(controller.elapsed) : "Tap to record")
        .font(.caption2)
        .monospacedDigit()
        .foregroundStyle(.secondary)
    }
  }

  static func format(_ elapsed: TimeInterval) -> String {
    let seconds = Int(elapsed)
    return "\(seconds / 60):\(String(format: "%02d", seconds % 60))"
  }
}

struct WatchCaptureList: View {
  @ObservedObject var controller: WatchCaptureController

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ForEach(controller.items) { item in
        HStack(alignment: .top, spacing: 6) {
          Image(systemName: item.displayStage.systemImageName)
            .foregroundStyle(item.displayStage == .inPoutine ? .green : .secondary)
          VStack(alignment: .leading, spacing: 2) {
            Text(item.summary)
              .font(.footnote)
              .lineLimit(2)
            Text(item.displayStage.label)
              .font(.caption2)
              .foregroundStyle(.secondary)
              .accessibilityIdentifier("watchCaptureStatus")
            if item.status == .failed {
              Button("Retry") { controller.retry(item) }
                .font(.caption2)
            }
          }
          Spacer(minLength: 0)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct WatchTextEntrySheet: View {
  var onSave: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var text = ""

  var body: some View {
    VStack {
      TextField("Type or dictate", text: $text)
        .submitLabel(.done)
        .onSubmit(save)
      Button("Save", action: save)
        .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
  }

  private func save() {
    onSave(text)
    dismiss()
  }
}

enum WKInterfaceDeviceScreen {
  static var width: CGFloat { WKInterfaceDevice.current().screenBounds.width }
  static var height: CGFloat { WKInterfaceDevice.current().screenBounds.height }
}
