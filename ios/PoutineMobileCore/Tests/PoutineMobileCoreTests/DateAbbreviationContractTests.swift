import Foundation
import Testing
@testable import PoutineMobileCore

// The compiled short-word table in DigitalPaperPage.swift must be the table in
// shared/contracts/dates/abbreviations.json. TypeScript imports that file.

@Suite("Date abbreviation contract")
struct DateAbbreviationContractTests {
  @Test func compiledTableMatchesTheSharedJson() throws {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent() // PoutineMobileCoreTests
      .deletingLastPathComponent() // Tests
      .deletingLastPathComponent() // PoutineMobileCore
      .deletingLastPathComponent() // ios
      .deletingLastPathComponent() // repo root
      .appendingPathComponent("shared/contracts/dates/abbreviations.json")
    let decoded = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: url))
    #expect(!decoded.isEmpty)
    #expect(dateKeywordAbbreviations == decoded)
  }
}

private func datesContractURL(_ name: String, file: String = #filePath) -> URL {
  URL(fileURLWithPath: file)
    .deletingLastPathComponent() // PoutineMobileCoreTests
    .deletingLastPathComponent() // Tests
    .deletingLastPathComponent() // PoutineMobileCore
    .deletingLastPathComponent() // ios
    .deletingLastPathComponent() // repo root
    .appendingPathComponent("shared/contracts/dates/\(name)")
}

@Suite("Date phrase contract")
struct DatePhraseContractTests {
  private struct DueDateCases: Decodable {
    struct Case: Decodable {
      let name: String
      let phrase: String
      let currentDate: String
      let dueDate: String?
      let reason: String
    }
    let dueDateCases: [Case]
  }

  @Test func compiledFuzzyKeywordsMatchTheSharedJson() throws {
    let decoded = try JSONDecoder().decode([String].self, from: Data(contentsOf: datesContractURL("fuzzy-keywords.json")))
    #expect(!decoded.isEmpty)
    #expect(fuzzyDateKeywords == decoded)
  }

  /// The corpus holds for a Sunday-first and a Monday-first calendar: weeks are Monday-based either way.
  @Test(arguments: [1, 2]) func duePhrasesMatchTheSharedCorpus(firstWeekday: Int) throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    calendar.locale = Locale(identifier: "en_US_POSIX")
    calendar.firstWeekday = firstWeekday
    let corpus = try JSONDecoder().decode(DueDateCases.self, from: Data(contentsOf: datesContractURL("due-phrases.json")))
    #expect(!corpus.dueDateCases.isEmpty)
    for item in corpus.dueDateCases {
      let parts = item.currentDate.split(separator: "-").compactMap { Int($0) }
      let anchor = try #require(calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])))
      let got = digitalPageNormalizeDueDatePhrase(item.phrase, currentDate: anchor, calendar: calendar)
      #expect(got.dueDate == item.dueDate, "\(item.name) dueDate")
      #expect(got.reason == item.reason, "\(item.name) reason")
    }
  }
}
