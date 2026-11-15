import Foundation
import Testing
@testable import PoutineMobileCore

struct ShareActivityItemsTests {
  private static let file = URL(fileURLWithPath: "/vault/.poutine/diagnostics/runtime-debug-export-1.jsonl")

  @Test("a file URL is shared alone, without the title or text beside it")
  func fileUrlIsTheOnlyItem() {
    #expect(ShareActivityItems.items(title: "Debug log", text: "notes", url: Self.file) == [.url(Self.file)])
  }

  @Test("a web URL keeps the title and text, in order")
  func webUrlKeepsTitleAndText() throws {
    let web = try #require(URL(string: "https://example.com/page"))
    #expect(ShareActivityItems.items(title: "Title", text: "Body", url: web) == [.text("Title"), .text("Body"), .url(web)])
  }

  @Test("missing values are left out, and nothing gives no items")
  func missingValuesAreLeftOut() {
    #expect(ShareActivityItems.items(title: nil, text: "Body", url: nil) == [.text("Body")])
    #expect(ShareActivityItems.items(title: nil, text: nil, url: nil).isEmpty)
  }
}
