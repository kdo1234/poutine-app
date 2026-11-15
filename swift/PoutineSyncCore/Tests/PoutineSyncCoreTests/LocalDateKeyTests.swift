import Foundation
import PoutineSyncCore
import Testing

@Test func localDateKeyIsGregorianWhateverTheDeviceCalendar() throws {
  let utc = try #require(TimeZone(identifier: "UTC"))
  let date = Date(timeIntervalSince1970: 1_772_600_000) // 2026-03-04T05:33:20Z
  #expect(LocalDateKey.string(from: date, timeZone: utc) == "2026-03-04")
  // The device calendars the old code followed would have counted another year.
  #expect(Calendar(identifier: .buddhist).component(.year, from: date) == 2569)
  #expect(Calendar(identifier: .japanese).component(.year, from: date) != 2026)
}

@Test func localDateKeyReadsOnlyRealDays() throws {
  let utc = try #require(TimeZone(identifier: "UTC"))
  #expect(LocalDateKey.date(from: "2026-02-30", timeZone: utc) == nil)
  #expect(LocalDateKey.date(from: "2026-2-3", timeZone: utc) == nil)
  let day = try #require(LocalDateKey.date(from: "2026-03-04", timeZone: utc))
  #expect(LocalDateKey.string(from: day, timeZone: utc) == "2026-03-04")
}
