import { deepEqual } from '../../domain/deepEqual'
/**
 * Shared ADF text helpers for the Jira Cloud and wiki converters
 * (jiraAdf.ts, jiraWiki.ts). One copy of each (D1c).
 */

export type AdfMark = { type: string; attrs?: Record<string, unknown> }

export type AdfNode = {
  type: string
  version?: number
  attrs?: Record<string, unknown>
  content?: AdfNode[]
  text?: string
  marks?: AdfMark[]
}

export function textNode(text: string, marks: AdfMark[]): AdfNode {
  return marks.length > 0 ? { type: 'text', text, marks: [...marks] } : { type: 'text', text }
}

export function mergeText(nodes: AdfNode[]): AdfNode[] {
  const merged: AdfNode[] = []
  for (const node of nodes) {
    const last = merged.at(-1)
    if (node.type === 'text' && !node.text) continue
    if (last?.type === 'text' && node.type === 'text' && deepEqual(last.marks ?? [], node.marks ?? [])) last.text = `${last.text ?? ''}${node.text ?? ''}`
    else merged.push(node)
  }
  return merged
}

export function attrText(node: AdfNode, key: string): string {
  const value = node.attrs?.[key]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}
