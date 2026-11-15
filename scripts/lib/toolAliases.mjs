/**
 * Tool aliases (Z10.1, APP-6). A second name kept for a chat or sandbox tool.
 * The counted phrases are built from parts so this file is not a hit.
 */

import { stripBlockComments, stripLineComments } from './textTails.mjs'

const aliasPhrase = new RegExp(`\\b${'Alias'} ${'of'}\\b`, 'g')
const removedTool = ['read', 'note', 'body'].join('_')
const removedName = new RegExp(`(['"])${removedTool}\\1`, 'g')

/** Code with comments removed. A `://` URL is not a comment. */
function codeOnly(source) {
  return stripLineComments(stripBlockComments(source), { keepAfterColon: true })
}

/**
 * How many tool aliases `source` keeps: a description that says a tool is an alias,
 * or the removed note-body tool name still registered.
 * @param {string} source
 */
export function toolAliasCount(source) {
  const code = codeOnly(source)
  return [...code.matchAll(aliasPhrase)].length + [...code.matchAll(removedName)].length
}
