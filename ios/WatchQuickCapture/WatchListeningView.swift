import PoutineListeningCore
import PoutineWatchCore
import SwiftUI
import WatchKit

/// The Watch Listening screen: what the iPhone is reading (chapter and
/// section), a big play / pause (Double Tap), and big buttons for Got it /
/// Missed it (only in the quiz pause), Repeat, Didn't get it and Add to queue.
/// The system Now Playing view still has next / previous; this screen adds
/// the Learn commands it can't.
struct WatchListeningView: View {
  @ObservedObject var controller: WatchListeningController

  private var screen: ListeningWatchScreenState { controller.screen }

  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        VStack(spacing: 2) {
          Text(screen.title)
            .font(.headline)
            .multilineTextAlignment(.center)
            .lineLimit(3)
            .accessibilityIdentifier("watchListeningChapter")
          if let subtitle = screen.subtitle {
            Text(subtitle)
              .font(.footnote)
              .foregroundStyle(screen.showsQuizAnswers ? Color.accentColor : .secondary)
              .multilineTextAlignment(.center)
              .accessibilityIdentifier("watchListeningSection")
          }
          if let progress = screen.progressLabel {
            Text(progress)
              .font(.caption2)
              .foregroundStyle(.secondary)
              .accessibilityLabel("Chapter \(progress)")
          }
        }
        .frame(maxWidth: .infinity)

        if screen.canPlayPause {
          WatchListeningPlayPauseButton(controller: controller)
        }

        ForEach(screen.actionButtons, id: \.self) { command in
          Button {
            controller.send(command)
          } label: {
            Label(command.watchLabel, systemImage: command.watchSystemImage)
              .frame(maxWidth: .infinity, minHeight: 32)
          }
          .buttonStyle(.borderedProminent)
          .tint(Self.tint(for: command))
          .disabled(controller.screen.pendingCommand != nil)
          .accessibilityIdentifier(command.watchAccessibilityIdentifier)
        }

        if let message = screen.message {
          Text(message)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .accessibilityIdentifier("watchListeningMessage")
        }

        if controller.usesTestHook {
          // UI-test hook: the command the screen sent, as the iPhone would receive it.
          Text("Sent: \(screen.lastSentCommand?.rawValue ?? "none")")
            .font(.caption2)
            .foregroundStyle(.secondary)
            .accessibilityIdentifier("watchListeningLastCommand")
        }
      }
    }
    .navigationTitle("Listening")
  }

  static func tint(for command: ListeningCommand) -> Color {
    switch command {
    case .gotIt: .green
    case .missedIt: .red
    case .didntGetIt: .orange
    default: .gray
    }
  }
}

struct WatchListeningPlayPauseButton: View {
  @ObservedObject var controller: WatchListeningController
  @ScaledMetric(relativeTo: .title3) private var glyphScale: CGFloat = 1

  var body: some View {
    let playing = controller.screen.isPlaying
    // Smaller than the Record button so the answer buttons fit under it on a 40 mm screen.
    let diameter = min(WKInterfaceDeviceScreen.width, WKInterfaceDeviceScreen.height) * 0.4
    Button {
      controller.playPause()
    } label: {
      ZStack {
        Circle().fill(Color.accentColor)
        Image(systemName: playing ? "pause.fill" : "play.fill")
          .font(.system(size: WatchGlyphSize.points(diameter: diameter, fraction: 0.4, typeScale: glyphScale), weight: .semibold))
          .foregroundStyle(.white)
      }
      .frame(width: diameter, height: diameter)
    }
    .buttonStyle(.plain)
    // Double Tap = play / pause while this screen is showing.
    .handGestureShortcut(.primaryAction)
    .accessibilityLabel(playing ? "Pause" : "Play")
    .accessibilityIdentifier("watchListeningPlayPause")
  }
}
