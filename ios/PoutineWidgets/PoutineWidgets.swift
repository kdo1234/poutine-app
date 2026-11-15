import ActivityKit
import AppIntents
import PoutineCapture
import SwiftUI
import WidgetKit

// Q1 always-available capture surfaces: Control Center / Lock Screen /
// Action button controls, a Home Screen + Lock Screen widget, and the
// recording Live Activity (Dynamic Island + Lock Screen) with a Stop button.
// Every button runs a capture App Intent (ios/CaptureIntents) in the app.

@main
struct PoutineWidgetsBundle: WidgetBundle {
  var body: some Widget {
    QuickCaptureWidget()
    RecordCaptureControl()
    TypeCaptureControl()
    CaptureRecordingLiveActivity()
  }
}

// MARK: Controls (Control Center, Lock Screen, Action button)

struct RecordCaptureControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "app.poutine.mobile.capture.record") {
      ControlWidgetButton(action: RecordCaptureIntent()) {
        Label("Record Capture", systemImage: "mic.circle.fill")
      }
    }
    .displayName("Record a Capture")
    .description("Press to start recording; press again to stop. It becomes a task in Poutine.")
  }
}

struct TypeCaptureControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "app.poutine.mobile.capture.type") {
      ControlWidgetButton(action: TypeCaptureIntent()) {
        Label("Type Capture", systemImage: "square.and.pencil")
      }
    }
    .displayName("Type a Capture")
    .description("Open Poutine straight into a text field.")
  }
}

// MARK: Home Screen / Lock Screen widget

struct QuickCaptureEntry: TimelineEntry {
  let date: Date
}

struct QuickCaptureProvider: TimelineProvider {
  func placeholder(in context: Context) -> QuickCaptureEntry { QuickCaptureEntry(date: Date()) }
  func getSnapshot(in context: Context, completion: @escaping (QuickCaptureEntry) -> Void) { completion(QuickCaptureEntry(date: Date())) }
  func getTimeline(in context: Context, completion: @escaping (Timeline<QuickCaptureEntry>) -> Void) {
    completion(Timeline(entries: [QuickCaptureEntry(date: Date())], policy: .never))
  }
}

struct QuickCaptureWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "app.poutine.mobile.capture.widget", provider: QuickCaptureProvider()) { _ in
      QuickCaptureWidgetView()
        .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("Quick Capture")
    .description("Record or type a capture in one tap.")
    .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
  }
}

struct QuickCaptureWidgetView: View {
  @Environment(\.widgetFamily) private var family

  var body: some View {
    switch family {
    case .accessoryCircular:
      Button(intent: RecordCaptureIntent()) {
        Image(systemName: "mic.fill").font(.title2)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Record a capture")
    case .accessoryRectangular:
      HStack {
        Button(intent: RecordCaptureIntent()) { Label("Record", systemImage: "mic.fill") }
        Button(intent: TypeCaptureIntent()) { Label("Type", systemImage: "square.and.pencil") }
      }
      .buttonStyle(.plain)
    default:
      VStack(alignment: .leading, spacing: 10) {
        Text("Capture").font(.headline)
        Button(intent: RecordCaptureIntent()) {
          Label("Record", systemImage: "mic.fill").frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        Button(intent: TypeCaptureIntent()) {
          Label("Type", systemImage: "square.and.pencil").frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
      }
    }
  }
}

// MARK: Recording Live Activity

struct CaptureRecordingLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: CaptureRecordingAttributes.self) { context in
      CaptureRecordingBanner(state: context.state)
        .padding()
        .activityBackgroundTint(Color(.systemBackground))
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Label(phaseLabel(context.state.phase), systemImage: context.state.phase == "paused" ? "pause.circle" : "mic.fill")
        }
        DynamicIslandExpandedRegion(.trailing) {
          elapsed(context.state)
        }
        DynamicIslandExpandedRegion(.bottom) {
          if context.state.phase == "recording" || context.state.phase == "paused" {
            Button(intent: StopCaptureRecordingIntent()) { Label("Stop", systemImage: "stop.fill") }
              .tint(.red)
          } else if let message = context.state.message {
            Text(message).font(.caption)
          }
        }
      } compactLeading: {
        Image(systemName: "mic.fill").foregroundStyle(.red)
      } compactTrailing: {
        elapsed(context.state).frame(maxWidth: 44)
      } minimal: {
        Image(systemName: "mic.fill").foregroundStyle(.red)
      }
    }
  }
}

struct CaptureRecordingBanner: View {
  let state: CaptureRecordingAttributes.ContentState

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: state.phase == "paused" ? "pause.circle.fill" : "mic.circle.fill")
        .font(.largeTitle)
        .foregroundStyle(.red)
      VStack(alignment: .leading) {
        Text(phaseLabel(state.phase)).font(.headline)
        if let message = state.message {
          Text(message).font(.caption).foregroundStyle(.secondary)
        } else {
          elapsed(state).font(.caption)
        }
      }
      Spacer()
      if state.phase == "recording" || state.phase == "paused" {
        Button(intent: StopCaptureRecordingIntent()) { Label("Stop", systemImage: "stop.fill") }
          .tint(.red)
      }
    }
  }
}

private func phaseLabel(_ phase: String) -> String {
  switch phase {
  case "paused": "Paused"
  case "saved": "Saved to Poutine"
  default: "Recording capture"
  }
}

private func elapsed(_ state: CaptureRecordingAttributes.ContentState) -> some View {
  Text(timerInterval: state.startedAt...state.endsAt, countsDown: false)
    .monospacedDigit()
}
