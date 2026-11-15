import PoutineListeningCore
import PoutineWatchCore
import SwiftUI
import WidgetKit

/// Watch-face complications and the Smart Stack widget (every model: Ultra,
/// Series, SE). Record opens the app straight into recording; Listen opens
/// the Learn Listening screen and resumes the walk on the iPhone.
@main
struct WatchCaptureWidgets: WidgetBundle {
  var body: some Widget {
    RecordCaptureWidget()
    ListeningWidget()
  }
}

struct RecordCaptureEntry: TimelineEntry {
  let date: Date
}

struct RecordCaptureProvider: TimelineProvider {
  func placeholder(in context: Context) -> RecordCaptureEntry { RecordCaptureEntry(date: Date()) }

  func getSnapshot(in context: Context, completion: @escaping (RecordCaptureEntry) -> Void) {
    completion(RecordCaptureEntry(date: Date()))
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<RecordCaptureEntry>) -> Void) {
    // A launcher: nothing changes over time.
    completion(Timeline(entries: [RecordCaptureEntry(date: Date())], policy: .never))
  }
}

struct RecordCaptureWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "app.poutine.watch.record", provider: RecordCaptureProvider()) { _ in
      RecordCaptureWidgetView()
        .widgetURL(WatchCaptureDeepLink.record)
        .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("Record in Poutine")
    .description("Start a voice capture. It becomes a task in Poutine.")
    .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular, .accessoryInline])
  }
}

struct RecordCaptureWidgetView: View {
  @Environment(\.widgetFamily) private var family

  var body: some View {
    switch family {
    case .accessoryRectangular:
      HStack(spacing: 6) {
        Image(systemName: "mic.circle.fill")
          .font(.title2)
          .widgetAccentable()
        VStack(alignment: .leading) {
          Text("Poutine")
            .font(.headline)
          Text("Tap to record")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
    case .accessoryInline:
      Label("Record in Poutine", systemImage: "mic.fill")
    case .accessoryCorner:
      Image(systemName: "mic.fill")
        .font(.title3)
        .widgetAccentable()
        .widgetLabel("Record")
    default:
      ZStack {
        AccessoryWidgetBackground()
        Image(systemName: "mic.fill")
          .font(.title2)
          .widgetAccentable()
      }
    }
  }
}

/// Learn listening (slice E): opens the Listening screen and resumes the walk
/// (`poutine-watch://listen/resume` sends `play` to the iPhone player). A
/// launcher like Record: it shows no walk state, so nothing reloads its timeline.
struct ListeningWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "app.poutine.watch.listen", provider: RecordCaptureProvider()) { _ in
      ListeningWidgetView()
        .widgetURL(ListeningWatchDeepLink.resume)
        .containerBackground(.fill.tertiary, for: .widget)
    }
    .configurationDisplayName("Listen in Poutine")
    .description("Open Listening and resume your Learn walk on iPhone.")
    .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryRectangular, .accessoryInline])
  }
}

struct ListeningWidgetView: View {
  @Environment(\.widgetFamily) private var family

  var body: some View {
    switch family {
    case .accessoryRectangular:
      HStack(spacing: 6) {
        Image(systemName: "headphones.circle.fill")
          .font(.title2)
          .widgetAccentable()
        VStack(alignment: .leading) {
          Text("Poutine")
            .font(.headline)
          Text("Resume listening")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      }
    case .accessoryInline:
      Label("Listen in Poutine", systemImage: "headphones")
    case .accessoryCorner:
      Image(systemName: "headphones")
        .font(.title3)
        .widgetAccentable()
        .widgetLabel("Listen")
    default:
      ZStack {
        AccessoryWidgetBackground()
        Image(systemName: "headphones")
          .font(.title2)
          .widgetAccentable()
      }
    }
  }
}
