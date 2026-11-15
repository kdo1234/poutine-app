import Foundation

/// One item the share sheet (UIActivityViewController) is handed.
public enum ShareActivityItem: Equatable, Sendable {
  case text(String)
  case url(URL)

  /// The value UIActivityViewController takes as an activity item.
  public var activityItem: Any {
    switch self {
    case let .text(value): value
    case let .url(value): value
    }
  }
}

/// The items PoutineShare.share hands the share sheet.
public enum ShareActivityItems {
  /// A file URL is shared alone: a title or text beside it would be a second item, so Save to
  /// Files or AirDrop would also send a text snippet next to the exported file. Any other share
  /// sends the title, the text and the URL, in that order, leaving out the missing ones.
  public static func items(title: String?, text: String?, url: URL?) -> [ShareActivityItem] {
    if let url, url.isFileURL { return [.url(url)] }
    return [title.map(ShareActivityItem.text), text.map(ShareActivityItem.text), url.map(ShareActivityItem.url)]
      .compactMap { $0 }
  }
}
