import { Fragment } from 'react'

/** Plain text with `backtick` spans rendered as <code> — the markup `errorExplainer.ts` uses. */
export function InlineCodeText({ text }: { text: string }) {
  const parts = text.split('`')
  return (
    <>
      {parts.map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : <Fragment key={index}>{part}</Fragment>))}
    </>
  )
}
