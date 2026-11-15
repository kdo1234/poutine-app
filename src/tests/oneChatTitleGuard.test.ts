// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { filesMatching, sourceFilesUnder } from './referenceIdentityScan'

// UI-4 / RULE-1: "New Chat" is one constant (untitledChatTitle in src/domain/chatSearch.ts); a chat titled
// anything else, "Conversation" included, keeps its title. Tests may spell the words.
// Generated files (the iOS menu table names a "New Chat" command) are not code that falls back to a title.
const spelling = /['"`]New Chat['"`]/u

describe('one untitled chat title', () => {
  it('no file but chatSearch.ts spells New Chat', () => {
    const files = [...sourceFilesUnder('src'), 'src/domain/chatSearch.ts'].filter((file) => !/\.gen(erated)?\.ts$/u.test(file))
    expect(filesMatching([...new Set(files)], spelling)).toEqual(['src/domain/chatSearch.ts'])
  })

  it('finds a planted spelling', () => {
    expect(spelling.test("const t = 'New Chat'")).toBe(true)
  })
})
