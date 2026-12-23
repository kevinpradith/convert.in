import { useRef, useState } from 'react'
import {
  assemblePages,
  hasFormFields,
  PAPERS,
  resizePages,
  type Paper,
} from '../../core/pdf-pages.ts'
import { drawPages } from '../../core/pdf-to-images.ts'
import { eachFile } from '../../core/pile.ts'
import { dotted } from '../../core/text.ts'
import { PageGrid, reorder, SelectAll, useSelection } from '../PageGrid.tsx'
import { RangeSelect } from '../RangeSelect.tsx'
import { Workspace } from '../Workspace.tsx'
import { Button, DownloadIcon, Field, RotateIcon, Select, TrashIcon } from '../kit.tsx'
import { useT } from '../i18n.ts'
import {
  message,
  newId,
  numbered,
  readBytes,
  save,
  saveAll,
  stem,
  toBlob,
  without,
} from '../files.ts'
import { useJob } from '../job.ts'

interface Source {
  id: string
  name: string
  bytes: Uint8Array
}

interface Page {
  id: string
  sourceId: string
  /** 0-based index inside its source document. */
  page: number
  url: string
  rotation: number
  caption: string
}

/**
 * Merge, reorder, rotate, delete and split are one screen rather than five,
 * because they are one operation underneath: pick pages and put them in order.
 */
export function Organize() {
  const t = useT()
  const [sources, setSources] = useState<Source[]>([])
  const [pages, setPages] = useState<Page[]>([])
  const selection = useSelection(pages)
  const { picked, chosen, pick } = selection
  /** Empty means every page keeps the size it arrived at. */
  const [paper, setPaper] = useState<Paper | ''>('')
  const [forms, setForms] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reading = useJob(setError)
  /** What is being read, in the order it was dropped. */
  const pile = useRef<File[]>([])
  // Two clicks inside one frame both reach the handler, and this tool hands
  // over one file per page: a double click on a forty-page split asks the
  // browser to save eighty.
  const building = useJob(setError)

  const busy = reading.busy ?? building.busy

  /**
   * Files that arrive while others are still being read go behind them. The
   * order they are dropped in is the order of the pages, and read side by side
   * a short second file would come before a long first one.
   */
  async function add(files: File[]) {
    pile.current.push(...files)
    setError(null)
    await reading.start(t.reading, async ({ signal, say }) => {
      // Pages can be told apart by their numbers too, so a browser that will not
      // show what is on them is no reason not to sort them.
      let unseen: string | null = null
      const failed = await eachFile(
        pile.current,
        (file) => file.name,
        async (file) => {
          say(t.reading)
          const source: Source = { id: newId(), name: file.name, bytes: await readBytes(file) }
          const hasForm = await hasFormFields(source.bytes)
          // Previews are rendered one page at a time, up front. That is fine for
          // everyday documents; page them in on scroll before opening books.
          const urls = await drawPages(source.bytes, {
            signal,
            onPage: (number, total) => say(t.progress(number, total)),
            onHidden: (failure) => {
              unseen = message(failure)
            },
          })
          const drawn = urls.map((url, page) => ({
            id: newId(),
            sourceId: source.id,
            page,
            url,
            rotation: 0,
            caption: `${stem(file.name)} · ${page + 1}`,
          }))
          if (hasForm) setForms(true)
          setSources((previous) => [...previous, source])
          setPages((previous) => [...previous, ...drawn])
        },
      )
      return () => {
        pile.current = []
        setError(failed ?? unseen)
      }
    })
  }

  /** With nothing selected, rotation applies to the whole document. */
  function rotate(delta: number) {
    setPages((previous) =>
      previous.map((page) =>
        picked.length === 0 || selection.has(page.id)
          ? { ...page, rotation: (((page.rotation + delta) % 360) + 360) % 360 }
          : page,
      ),
    )
  }

  function remove(gone: string[]) {
    setPages((previous) => without(previous, gone))
    pick([])
  }

  function clear() {
    reading.stop()
    pile.current = []
    for (const page of pages) URL.revokeObjectURL(page.url)
    setPages([])
    setSources([])
    setForms(false)
    setError(null)
  }

  async function build(groups: Page[][]): Promise<Uint8Array[]> {
    const order = new Map(sources.map((source, index) => [source.id, index]))
    const bytes = sources.map((source) => source.bytes)
    return Promise.all(
      groups.map(async (group) => {
        const assembled = await assemblePages(
          bytes,
          group.map((page) => ({
            source: order.get(page.sourceId)!,
            page: page.page,
            rotate: page.rotation,
          })),
        )
        // Sizing is the last step, so it applies to the pages that were kept
        // rather than to every page of every source.
        return paper === '' ? assembled : resizePages(assembled, { paper })
      }),
    )
  }

  const baseName = sources.length === 1 ? stem(sources[0]!.name) : 'convert.in'

  async function saveOne() {
    setError(null)
    await building.start(t.building, async () => {
      const [pdf] = await build([pages])
      save(toBlob(pdf!), `${baseName}.pdf`)
    })
  }

  async function saveSeparately() {
    setError(null)
    await building.start(t.organize.splitting, async () => {
      const parts = await build(chosen.map((page) => [page]))
      await saveAll(
        parts.map((pdf, index) => ({
          blob: toBlob(pdf),
          name: `${numbered(baseName, index, parts.length)}.pdf`,
        })),
      )
    })
  }

  return (
    <Workspace
      tool="organize"
      accept=".pdf"
      onFiles={add}
      loaded={pages.length > 0}
      add={t.batch.add}
      count={dotted(
        t.pages(pages.length),
        sources.length > 1 && t.organize.files(sources.length),
        picked.length > 0 && t.selected(picked.length),
      )}
      controls={
        <>
          <RangeSelect selection={selection} />
          <SelectAll selection={selection} />
          <Button variant="ghost" onClick={() => rotate(-90)} title={t.organize.rotateLeft}>
            <span className="-scale-x-100">
              <RotateIcon />
            </span>
          </Button>
          <Button variant="ghost" onClick={() => rotate(90)} title={t.organize.rotateRight}>
            <RotateIcon />
          </Button>
          <Button
            variant="ghost"
            onClick={() => remove(picked.map((page) => page.id))}
            disabled={picked.length === 0}
            title={t.organize.deleteSelected}
          >
            <TrashIcon />
          </Button>
        </>
      }
      onClear={clear}
      busy={busy}
      error={error}
      footer={
        <>
          <span className="text-muted text-[12px]">
            {forms
              ? t.organize.formsWarning
              : picked.length === 0
                ? t.organize.nothingSelected
                : t.organize.someSelected(picked.length)}
          </span>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Field label={t.organize.paper}>
              <Select
                aria-label={t.organize.paperLabel}
                value={paper}
                onChange={setPaper}
                options={[
                  { value: '', label: t.organize.paperAsIs },
                  ...PAPERS.map((size) => ({ value: size, label: size.toUpperCase() })),
                ]}
              />
            </Field>
            <Button onClick={() => void saveSeparately()} disabled={busy !== null}>
              {t.organize.saveSeparately}
            </Button>
            <Button variant="primary" onClick={() => void saveOne()} disabled={busy !== null}>
              <DownloadIcon />
              {busy ?? t.savePdf}
            </Button>
          </div>
        </>
      }
    >
      <PageGrid
        tiles={pages}
        selection={selection}
        onReorder={(dragId, overId) => setPages((previous) => reorder(previous, dragId, overId))}
        onRemove={(id) => remove([id])}
      />
    </Workspace>
  )
}
