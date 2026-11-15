import { recordWithDefaults } from './newRecord'
import { createBlankObjectRecord } from './objectCreation'
import type { SourceRecord } from './types'
import { nowDate } from './dateKeys'

export type CreateBlankSourceRecordInput = {
  id?: string
  now?: string
}

export type CreateWebClipSourceRecordInput = {
  id: string
  title: string
  url: string
  canonicalUri: string
  contentHash: string
  now: string
  readableHtmlPath?: string
  readableMarkdownPath?: string
  readableText?: string
  screenshotHash?: string
  screenshotPath?: string
  screenshotThumbPath?: string
}

export function createBlankSourceRecord(input: CreateBlankSourceRecordInput = {}): SourceRecord {
  return createBlankObjectRecord('source', input.id ? { id: input.id } : {}, input.now ? new Date(input.now) : nowDate())
}

export function createWebClipSourceRecord(input: CreateWebClipSourceRecordInput): SourceRecord {
  return recordWithDefaults('source', {
    id: input.id,
    name: input.title,
    mediaType: 'web',
    uri: input.url,
    canonicalUri: input.canonicalUri,
    contentHash: input.contentHash,
    createdAt: input.now,
    updatedAt: input.now,
    pinned: false,
    archived: false,
    readableExtractor: 'browser-clipper',
    readableExtractedAt: input.now,
    readableHtmlPath: input.readableHtmlPath,
    readableMarkdownPath: input.readableMarkdownPath,
    readableText: input.readableText,
    screenshotHash: input.screenshotHash,
    screenshotPath: input.screenshotPath,
    screenshotThumbPath: input.screenshotThumbPath,
  })
}
