import Foundation
import Testing
@testable import PoutineMobileCore

private func gregorian(secondsFromGMT: Int) throws -> Calendar {
  let zone = try #require(TimeZone(secondsFromGMT: secondsFromGMT))
  return PaperPageId.localGregorian(timeZone: zone)
}

private func date(_ calendar: Calendar, year: Int, month: Int, day: Int, hour: Int, minute: Int, second: Int) throws -> Date {
  var parts = DateComponents()
  parts.calendar = calendar
  parts.timeZone = calendar.timeZone
  parts.year = year
  parts.month = month
  parts.day = day
  parts.hour = hour
  parts.minute = minute
  parts.second = second
  return try #require(calendar.date(from: parts))
}

@Test func paperPageIdStampMatchesTheDesktopLocalClock() throws {
  let utc = try gregorian(secondsFromGMT: 0)
  let evening = try date(utc, year: 2026, month: 5, day: 12, hour: 22, minute: 30, second: 15)
  #expect(PaperPageId.localStamp(evening, calendar: utc) == "260512_223015")
  let morning = try date(utc, year: 2026, month: 5, day: 13, hour: 2, minute: 30, second: 15)
  #expect(PaperPageId.localStamp(morning, calendar: utc) == "260513_023015")

  let plusTwo = try gregorian(secondsFromGMT: 7_200)
  #expect(PaperPageId.localStamp(evening, calendar: plusTwo) == "260513_003015")
}

@Test func paperPageIdBase36RejectsBytesPastTheAlphabetMultiple() {
  // 252...255 are past 36*7. 0, 10, 35, 36 map to 0, a, z, 0. The first batch
  // accepts one character so the loop has to ask again.
  var batches: [[UInt8]] = [[252, 253, 254, 255, 0], [10, 255, 35, 36]]
  let text = PaperPageId.base36(length: 4) { _ in
    batches.isEmpty ? [UInt8(0)] : batches.removeFirst()
  }
  #expect(text == "0az0")
  #expect(PaperPageId.acceptLimit == 252)
}

@Test func paperPageIdMintUsesTheCreatePageIdShape() throws {
  let utc = try gregorian(secondsFromGMT: 0)
  let evening = try date(utc, year: 2026, month: 5, day: 12, hour: 22, minute: 30, second: 15)
  let stamp = PaperPageId.localStamp(evening)
  let id = PaperPageId.minted(at: evening)
  let prefix = "paper_\(stamp)_"
  #expect(id.hasPrefix(prefix))
  let random = String(id.dropFirst(prefix.count))
  #expect(random.count == 4)
  #expect(random.allSatisfy { PaperPageId.alphabet.contains($0) })
  // The existing path check still accepts a stored 8-hex id and the new one.
  #expect(PaperEditorBridgeContract.paperId(in: ["paperId": "paper_a1b2c3d4"]) == "paper_a1b2c3d4")
  #expect(PaperEditorBridgeContract.paperId(in: ["paperId": id]) == id)
}
