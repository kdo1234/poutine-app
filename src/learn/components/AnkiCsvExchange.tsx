import { useRef, type ReactNode } from 'react'
import { FileInput } from '../../components/FormAtoms'
import { TextButton } from '../../components/TextButton'
import { ankiCardsToCsv, ankiCardsWithFront, parseAnkiCsv, type AnkiCsvCard } from '../../domain/ankiCsv'
import { publishAppNotice, reportUiPromiseFailure } from '../../app/appNoticeStore'

function downloadCsv(text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'cards.csv'
  link.click()
  URL.revokeObjectURL(url)
}

/** Anki CSV (front, back, tags). No .apkg (K10). Import goes through the caller's create path. */
export function AnkiCsvExchange({ cards, onImport }: {
  cards: readonly AnkiCsvCard[]
  onImport: (cards: readonly AnkiCsvCard[]) => void
}): ReactNode {
  const fileRef = useRef<HTMLInputElement | null>(null)
  return (
    <div className="anki-csv-exchange">
      <TextButton onClick={() => fileRef.current?.click()}>Import Anki CSV</TextButton>
      <FileInput
        ref={fileRef}
        accept=".csv,text/csv"
        onFiles={(files) => {
          const file = files[0]
          if (file) void (async () => {
            try {
              const { cards: imported, skipped } = ankiCardsWithFront(parseAnkiCsv(await file.text()))
              onImport(imported)
              if (skipped > 0) {
                publishAppNotice({
                  key: 'anki-import-skipped',
                  noticeClass: 'operation',
                  title: 'Some rows were not imported',
                  message: `${skipped} ${skipped === 1 ? 'row' : 'rows'} of ${file.name} had no front, so ${skipped === 1 ? 'it was' : 'they were'} skipped.`,
                  oneOff: true,
                })
              }
            } catch (error) {
              reportUiPromiseFailure(error)
            }
          })()
        }}
      />
      <TextButton onClick={() => downloadCsv(ankiCardsToCsv(cards))}>Export Anki CSV</TextButton>
    </div>
  )
}
