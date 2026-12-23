import { useState } from 'react'
import { pdfToImages } from '../../core/pdf-to-images.ts'
import { dotted } from '../../core/text.ts'
import { BatchWorkspace, useBatch } from '../batch.tsx'
import { PageGrid, SelectAll, useSelection } from '../PageGrid.tsx'
import { RangeSelect } from '../RangeSelect.tsx'
import { Button, DownloadIcon, Field, Segmented } from '../kit.tsx'
import { useT } from '../i18n.ts'
import { numbered, saveAll, stem } from '../files.ts'
import { useJob } from '../job.ts'
import { usePages } from '../pages.ts'

type Format = 'image/png' | 'image/jpeg'

export function PdfToImages() {
  const t = useT()
  const batch = useBatch()
  const { pages, busy: drawing } = usePages(batch.only, batch.setError)
  // Two clicks inside one frame both reach the handler, and this one saves a
  // file per page: a double click on a forty-page export asks for eighty.
  const exporting = useJob(batch.setError)
  const selection = useSelection(pages)
  const { chosen } = selection
  const [format, setFormat] = useState<Format>('image/png')
  const [scale, setScale] = useState('2')

  const item = batch.only
  const busy = drawing ?? exporting.busy

  async function exportImages() {
    if (!item) return
    batch.setError(null)
    await exporting.start(t.export.rendering, async ({ say }) => {
      const images = await pdfToImages(item.bytes, {
        scale: Number(scale),
        type: format,
        pages: chosen.map((page) => page.number),
        onPage: (done, total) => say(t.progress(done, total)),
      })
      const extension = format === 'image/png' ? 'png' : 'jpg'
      const base = stem(item.name)
      await saveAll(
        images.map((blob, index) => ({
          blob,
          name: `${numbered(base, index, images.length)}.${extension}`,
        })),
      )
    })
  }

  return (
    <BatchWorkspace
      tool="export"
      batch={batch}
      onFiles={batch.open}
      // Only the document with its pages: until they are drawn there is nothing
      // to pick from, and the window says how far along it is.
      loaded={pages.length > 0}
      add={t.openAnother}
      count={dotted(item?.name, t.pages(pages.length))}
      controls={
        <>
          <RangeSelect selection={selection} />
          <SelectAll selection={selection} />
        </>
      }
      busy={busy}
      footer={
        <>
          <Field label={t.export.format}>
            <Segmented
              value={format}
              onChange={setFormat}
              options={[
                { value: 'image/png', label: 'PNG' },
                { value: 'image/jpeg', label: 'JPEG' },
              ]}
            />
          </Field>
          <Field label={t.export.size}>
            <Segmented
              value={scale}
              onChange={setScale}
              options={[
                { value: '1', label: '72 dpi' },
                { value: '2', label: '144 dpi' },
                // 300 rather than the 288 that four times 72 gives: 300 is
                // the number a print shop asks for, and being told 288 when
                // the form said 300 is a question nobody should have to ask.
                { value: String(300 / 72), label: '300 dpi' },
              ]}
            />
          </Field>
          <Button variant="primary" onClick={() => void exportImages()} disabled={busy !== null}>
            <DownloadIcon />
            {busy ?? t.export.save(chosen.length)}
          </Button>
        </>
      }
    >
      <PageGrid tiles={pages} selection={selection} />
    </BatchWorkspace>
  )
}
