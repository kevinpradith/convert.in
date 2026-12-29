import { useState } from 'react'
import { imagesToPdf, type Orientation, type PageSize } from '../../core/images-to-pdf.ts'
import { decodeImage } from '../../core/images-browser.ts'
import { dotted } from '../../core/text.ts'
import { PageGrid, reorder, useSelection } from '../PageGrid.tsx'
import { Workspace } from '../Workspace.tsx'
import { Button, DownloadIcon, Field, Segmented, TextInput, TrashIcon } from '../kit.tsx'
import { useT } from '../i18n.ts'
import { newId, PICTURES, readBytes, save, stem, toBlob, without } from '../files.ts'
import { useJob } from '../job.ts'

interface Item {
  id: string
  file: File
  url: string
}

/**
 * "shot2.png" belongs before "shot10.png". A file picker hands them over in
 * whatever order it feels like, and a plain sort puts 10 first because "1" is
 * less than "2", which is how a holiday album ends up shuffled. Dragging a tile
 * still overrides this.
 */
const collate = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare

export function ImagesToPdf() {
  const t = useT()
  const [items, setItems] = useState<Item[]>([])
  const selection = useSelection(items)
  const { ids, picked, pick } = selection
  const [pageSize, setPageSize] = useState<PageSize>('fit')
  const [orientation, setOrientation] = useState<Orientation>('auto')
  const [margin, setMargin] = useState('0')
  const [dpi, setDpi] = useState('')
  const [error, setError] = useState<string | null>(null)
  const { busy, start } = useJob(setError)

  function add(files: File[]) {
    setError(null)
    const sorted = [...files].sort((a, b) => collate(a.name, b.name))
    setItems((previous) => [
      ...previous,
      ...sorted.map((file) => ({ id: newId(), file, url: URL.createObjectURL(file) })),
    ])
  }

  function remove(gone: string[]) {
    setItems((previous) => without(previous, gone))
    pick([])
  }

  function clear() {
    remove(ids)
    setError(null)
  }

  async function exportPdf() {
    setError(null)
    await start(t.building, async () => {
      const bytes = await Promise.all(items.map((item) => readBytes(item.file)))
      const pdf = await imagesToPdf(bytes, {
        pageSize,
        orientation,
        marginPt: Number(margin) || 0,
        ...(Number(dpi) > 0 ? { dpi: Number(dpi) } : {}),
        // Anything the browser can read. PDF holds only JPEG and PNG, so the
        // rest are decoded and re-written as PNG on the way in.
        decode: decodeImage,
        names: items.map((item) => item.file.name),
      })
      save(toBlob(pdf), `${stem(items[0]!.file.name)}.pdf`)
    })
  }

  return (
    <Workspace
      tool="images"
      accept={PICTURES}
      onFiles={add}
      loaded={items.length > 0}
      add={t.pictures.add}
      count={dotted(t.pictures.count(items.length), picked.length > 0 && t.selected(picked.length))}
      controls={
        picked.length > 0 && (
          <Button variant="ghost" onClick={() => remove(picked.map((item) => item.id))}>
            <TrashIcon />
            {t.remove}
          </Button>
        )
      }
      onClear={clear}
      error={error}
      footer={
        <>
          <Field label={t.images.page}>
            <Segmented
              value={pageSize}
              onChange={setPageSize}
              options={[
                { value: 'fit', label: t.images.fit },
                { value: 'a4', label: t.images.a4 },
                { value: 'letter', label: t.images.letter },
              ]}
            />
          </Field>
          <Field label={t.images.turn}>
            <Segmented
              value={orientation}
              onChange={setOrientation}
              options={[
                { value: 'auto', label: t.images.auto },
                { value: 'portrait', label: t.images.portrait },
                { value: 'landscape', label: t.images.landscape },
              ]}
            />
          </Field>
          <Field label={t.images.margin}>
            <TextInput
              type="number"
              min="0"
              aria-label={t.images.marginLabel}
              value={margin}
              onChange={setMargin}
              className="w-[68px]"
            />
          </Field>
          {/* Only 'fit' takes its size from the image; a4 and letter are the
              size they are whatever the resolution says. */}
          {pageSize === 'fit' && (
            <Field label={t.images.dpi}>
              <TextInput
                type="number"
                min="1"
                placeholder={t.images.dpiAuto}
                aria-label={t.images.dpiLabel}
                value={dpi}
                onChange={setDpi}
                className="w-[128px]"
              />
            </Field>
          )}
          <Button variant="primary" onClick={() => void exportPdf()} disabled={busy !== null}>
            <DownloadIcon />
            {busy ?? t.savePdf}
          </Button>
        </>
      }
    >
      <PageGrid
        tiles={items.map(({ id, url, file }) => ({ id, url, caption: file.name }))}
        selection={selection}
        onReorder={(dragId, overId) => setItems((previous) => reorder(previous, dragId, overId))}
        onRemove={(id) => remove([id])}
      />
    </Workspace>
  )
}
