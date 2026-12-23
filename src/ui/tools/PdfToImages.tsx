import { useState } from 'react'
import { pdfToImages } from '../../core/pdf-to-images.ts'
import { useBatch } from '../batch.tsx'
import { FilePicker } from '../Dropzone.tsx'
import { PageGrid, type Tile } from '../PageGrid.tsx'
import { RangeSelect } from '../RangeSelect.tsx'
import { Spacer, Workspace } from '../Workspace.tsx'
import { Button, DownloadIcon, ExportIcon, Field, PlusIcon, Segmented } from '../kit.tsx'
import { useT } from '../i18n.ts'
import { numbered, saveAll, stem } from '../files.ts'
import { useJob } from '../job.ts'
import { usePages } from '../pages.ts'

const ACCEPT = '.pdf'

type Format = 'image/png' | 'image/jpeg'

export function PdfToImages() {
  const t = useT()
  const batch = useBatch()
  const { pages, busy: drawing } = usePages(batch.only, batch.setError)
  // Two clicks inside one frame both reach the handler, and this one saves a
  // file per page: a double click on a forty-page export asks for eighty.
  const exporting = useJob(batch.setError)
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [format, setFormat] = useState<Format>('image/png')
  const [scale, setScale] = useState('2')

  const busy = drawing ?? exporting.busy
  // Only the document with its pages: until they are drawn there is nothing to
  // pick from, and the window says how far along it is.
  const loaded = pages.length > 0 ? batch.only : undefined
  // Asked of the pages that are there rather than of the selection, which still
  // names those of a document that has gone.
  const picked = pages.filter((page) => selected.has(page.id))
  const chosen = picked.length > 0 ? picked : pages
  const all = picked.length === pages.length

  function open(files: File[]) {
    // One document at a time, and the one before it goes.
    batch.clear()
    void batch.add(files.slice(0, 1))
  }

  function toggle(id: string) {
    setSelected((previous) => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  async function exportImages() {
    if (!loaded) return
    batch.setError(null)
    await exporting.start(t.export.rendering, async ({ say }) => {
      const images = await pdfToImages(loaded.bytes, {
        scale: Number(scale),
        type: format,
        pages: chosen.map((page) => page.number),
        onPage: (done, total) => say(t.progress(done, total)),
      })
      const extension = format === 'image/png' ? 'png' : 'jpg'
      const base = stem(loaded.name)
      await saveAll(
        images.map((blob, index) => ({
          blob,
          name: `${numbered(base, index, images.length)}.${extension}`,
        })),
      )
    })
  }

  const tiles: Tile[] = pages.map((page) => ({
    id: page.id,
    url: page.url,
    caption: t.export.pageLabel(page.number),
  }))

  return (
    <Workspace
      title={t.tools.export.label}
      accept={ACCEPT}
      onFiles={open}
      error={batch.error}
      busy={busy}
      empty={
        loaded
          ? undefined
          : { icon: <ExportIcon />, title: t.export.emptyTitle, hint: t.export.emptyHint }
      }
      toolbar={
        loaded ? (
          <>
            <FilePicker accept={ACCEPT} onFiles={open}>
              <Button>
                <PlusIcon />
                {t.export.open}
              </Button>
            </FilePicker>
            <span className="text-muted text-body hidden truncate sm:inline">
              {loaded.name} · {t.export.pages(pages.length)}
            </span>
            <Spacer />
            <RangeSelect
              total={pages.length}
              onSelect={(indices) => setSelected(new Set(indices.map((i) => pages[i]!.id)))}
            />
            <Button
              variant="ghost"
              onClick={() => setSelected(all ? new Set() : new Set(pages.map((page) => page.id)))}
            >
              {all ? t.deselectAll : t.selectAll}
            </Button>
            <Button variant="ghost" onClick={batch.clear}>
              {t.clear}
            </Button>
          </>
        ) : undefined
      }
      footer={
        loaded ? (
          <>
            <Field label={t.export.format}>
              <Segmented
                label={t.export.format}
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
                label={t.export.size}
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
            <Button
              variant="primary"
              className="ml-auto"
              onClick={exportImages}
              disabled={busy !== null}
            >
              <DownloadIcon />
              {busy ?? t.export.save(chosen.length)}
            </Button>
          </>
        ) : undefined
      }
    >
      <PageGrid tiles={tiles} selected={selected} onToggle={toggle} />
    </Workspace>
  )
}
