import Foundation
import PoutineSyncCore
import Testing

@Test func nativeLoggerValidatesStableEventIds() {
  #expect(PoutineNativeLogFormatter.isValidEvent("native.vault.bootstrap.started"))
  #expect(PoutineNativeLogFormatter.isValidEvent("native.git_archive.create_failed"))
  #expect(!PoutineNativeLogFormatter.isValidEvent("Native.Vault.Started"))
  #expect(!PoutineNativeLogFormatter.isValidEvent("native"))
  #expect(!PoutineNativeLogFormatter.isValidEvent("native.vault started"))
}

@Test func nativeLoggerRedactsContentLikeFields() {
  let details = PoutineNativeLogDetails.safe([
    "objectId": .string("task_123"),
    "markdown": .string("# private note"),
    "clipboardText": .string("secret copied text"),
    "prompt": .string("model prompt"),
    "completion": .string("model completion"),
    "title": .string("private title"),
    "token": .string("secret-token"),
    "apiKey": .string("secret-api-key"),
    "auth": .string("secret-auth"),
  ])

  let formatted = PoutineNativeLogFormatter.format(level: .info, event: "native.vault.test", details: details)

  #expect(formatted.privateDetails.contains("objectId=\"task_123\""))
  #expect(formatted.privateDetails.contains("markdown=\"[redacted:string,14]\""))
  #expect(formatted.privateDetails.contains("clipboardText=\"[redacted:string,18]\""))
  #expect(formatted.privateDetails.contains("prompt=\"[redacted:string,12]\""))
  #expect(formatted.privateDetails.contains("completion=\"[redacted:string,16]\""))
  #expect(formatted.privateDetails.contains("title=\"[redacted:string,13]\""))
  #expect(formatted.privateDetails.contains("token=\"[redacted:secret]\""))
  #expect(formatted.privateDetails.contains("apiKey=\"[redacted:secret]\""))
  #expect(formatted.privateDetails.contains("auth=\"[redacted:secret]\""))
  #expect(!formatted.privateDetails.contains("private note"))
  #expect(!formatted.privateDetails.contains("secret copied text"))
  #expect(!formatted.privateDetails.contains("model prompt"))
  #expect(!formatted.privateDetails.contains("model completion"))
  #expect(!formatted.privateDetails.contains("private title"))
}

@Test func nativeLoggerRedactsPIIPatternsInOtherwiseSafeStrings() {
  // A key-shaped value is built from parts, so no tracked file holds the whole literal (secret scanners).
  let opaque = String(repeating: "abc123456789", count: 3)
  let sentence = "user@example.com opened /Users/example/Documents/PoutineVaults/VaultBeta and https://example.com/a?token=abc with Bearer \(opaque)"
  let details = PoutineNativeLogDetails.safe([
    "userAgent": .string(sentence),
    "status": .string(sentence),
    "values": .stringArray([
      "C:\\Users\\x\\Vault\\file.toml",
      "opaque \(opaque)",
    ]),
  ])

  let formatted = PoutineNativeLogFormatter.format(level: .info, event: "native.vault.patterns", details: details)

  #expect(formatted.privateDetails.contains("userAgent=\"[email] opened [path:"))
  #expect(formatted.privateDetails.contains("] and [url] with Bearer [secret]\""))
  #expect(formatted.privateDetails.contains("status=\"[redacted:string,\(sentence.utf16.count)]\""))
  #expect(formatted.privateDetails.contains("values=[\"[redacted:string,26]\",\"[redacted:string,43]\"]"))
  #expect(!formatted.privateDetails.contains("user@example.com"))
  #expect(!formatted.privateDetails.contains("/Users/example/Documents"))
  #expect(!formatted.privateDetails.contains("VaultBeta"))
  #expect(!formatted.privateDetails.contains("https://example.com"))
  #expect(!formatted.privateDetails.contains("C:\\Users"))
  #expect(!formatted.privateDetails.contains(opaque))
}

@Test func nativeLoggerCapsLongStringsLikeRuntimeLogger() {
  let longValue = String(repeating: "a ", count: 503)
  let details = PoutineNativeLogDetails.safe([
    "userAgent": .string(longValue),
  ])

  let formatted = PoutineNativeLogFormatter.format(level: .info, event: "native.vault.long_string", details: details)

  #expect(formatted.privateDetails.contains("userAgent=\"[redacted:string,1006]\""))
  #expect(!formatted.privateDetails.contains("a a "))
  #expect(PoutineLogRedaction.redactString(longValue) == String(longValue.prefix(1000)) + "…")
}

@Test func nativeLoggerPathTokenDoesNotRenderAnyPathPart() {
  let url = URL(fileURLWithPath: "/Users/example/Documents/PoutineVaults/VaultBeta/task/task_123.toml")
  let details = PoutineNativeLogDetails.safe([
    "objectPath": .pathToken(url),
    "sourcePath": .string(url.path),
  ])

  let formatted = PoutineNativeLogFormatter.format(level: .info, event: "native.vault.path", details: details)

  let token = PoutineLogRedaction.pathToken(url.path)
  #expect(token.hasPrefix("[path:") && token.hasSuffix(".toml]"))
  #expect(formatted.privateDetails.contains("objectPath=\"\(token)\""))
  #expect(formatted.privateDetails.contains("sourcePath=\"\(token)\""))
  #expect(!formatted.privateDetails.contains("task_123"))
  #expect(!formatted.privateDetails.contains("/Users/example/Documents"))
  #expect(!formatted.privateDetails.contains("PoutineVaults/VaultBeta"))
}

@Test func nativeLoggerURLKeyDropsQueryStringsAndPath() {
  let details = PoutineNativeLogDetails.safe([
    "sourceUrl": .string("https://example.com/private/path?token=abc123"),
  ])

  let formatted = PoutineNativeLogFormatter.format(level: .warn, event: "native.share.url", details: details)

  #expect(formatted.privateDetails.contains("sourceUrl=\"[path:"))
  #expect(!formatted.privateDetails.contains("abc123"))
  #expect(!formatted.privateDetails.contains("private/path"))
  #expect(!formatted.privateDetails.contains("example.com"))
}

@Test func nativeLoggerErrorSummaryKeepsDomainAndCodeOnly() {
  let error = NSError(domain: NSCocoaErrorDomain, code: 4, userInfo: [
    NSLocalizedDescriptionKey: "The file /Users/example/Documents/PoutineVaults/VaultBeta/task/private.toml could not be opened.",
  ])
  let details = PoutineNativeLogDetails.error(error, fields: [
    "operation": .string("read"),
  ])

  let formatted = PoutineNativeLogFormatter.format(level: .error, event: "native.vault.error", details: details)

  #expect(formatted.privateDetails.contains("operation=\"read\""))
  #expect(formatted.privateDetails.contains("errorDomain=\"NSCocoaErrorDomain\""))
  #expect(formatted.privateDetails.contains("errorCode=4"))
  #expect(!formatted.privateDetails.contains("private.toml"))
  #expect(!formatted.privateDetails.contains("/Users/example/Documents"))
}

@Test func nativeLoggerInvalidEventFallsBackToStableEventName() {
  let formatted = PoutineNativeLogFormatter.format(level: .info, event: "Native Bad Event", details: .safe())

  #expect(formatted.event == "native.invalid_event")
}
