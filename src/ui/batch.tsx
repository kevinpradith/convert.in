import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { eachFile } from '../core/pile.ts'
import { dotted } from '../core/text.ts'
import { humanSize } from '../core/units.ts'
import { newId, readBytes, save, saveAll, stem, toBlob, useOnce, without } from './files.ts'
import { useT } from './i18n.ts'
import { useJob, type Job } from './job.ts'
import { Button, CrossIcon, DownloadIcon } from './kit.tsx'
import { Spacer, Workspace, type WorkspaceProps } from './Workspace.tsx'

/** A finished file, waiting for the Download button. */
export interface Output {
  blob: Blob
  name: string
  size: number
}

export interface Item {
  id: string
  name: string
  bytes: Uint8Array
  /** The file as it arrived, for a tool that shows it rather than listing it. */
  url: string
  /** What the last run made of it, absent when it produced nothing worth saving. */
  result?: Output
  /** What the last run had to say about it, whether or not it produced a file. */
  note?: string
}

/** A finished PDF, called after the file it was made from. */
export function pdfOf(item: Item, what: string, bytes: Uint8Array): Output {
  return { blob: toBlob(bytes), name: `${stem(item.name)}-${what}.pdf`, size: bytes.length }
}

/**
 * The loaded-files half of a tool: a list, a run that walks it, and a download
 * that knows whether it is handing over one file or twenty.
 *
 * The tools that use this differ only in the work they do per file and the
 * controls above it, and every one of them used to carry its own copy of the
 * loading, the progress counter and the error handling.
 */
export function useBatch() {
  const t = useT()
  // Two clicks inside one frame both reach here, because the button that
  // disabled itself has not re-rendered yet.
  const once = useOnce()
  const [items, setItems] = useState<Item[]>([])
  const [error, setError] = useState<string | null>(null)
  const job = useJob(setError)
  /** How often this was cleared, which tells files still being read by then from those wanted now. */
  const cleared = useRef(0)

  /**
   * Adds to whatever is loaded rather than replacing it, so files can arrive in
   * several drops. Hands back what it just read, because a caller that needs to
   * look inside a file needs the ids that came with it.
   */
  async function add(files: File[]): Promise<Item[]> {
    const before = cleared.current
    setError(null)
    const loaded: Item[] = []
    // Reading can fail as well: a file can go away between being dropped and
    // being read.
    const failed = await eachFile(
      files,
      (file) => file.name,
      async (file) => {
        const bytes = await readBytes(file)
        loaded.push({ id: newId(), name: file.name, bytes, url: URL.createObjectURL(file) })
      },
    )
    if (cleared.current !== before) {
      for (const item of loaded) URL.revokeObjectURL(item.url)
      return []
    }
    setError(failed)
    setItems((previous) => [...previous, ...loaded])
    return loaded
  }

  function clear(): void {
    cleared.current += 1
    job.stop()
    for (const item of items) URL.revokeObjectURL(item.url)
    setItems([])
    setError(null)
  }

  /** One document at a time: this one takes the place of what is there. */
  function open(files: File[]): void {
    clear()
    void add(files.slice(0, 1))
  }

  function remove(id: string): void {
    // Without the last one there is nothing left to be at work on.
    if (items.every((item) => item.id === id)) return clear()
    setItems((previous) => without(previous, [id]))
  }

  /** Drops every result, and the run that is making new ones. */
  function forget(): void {
    job.stop()
    setItems((previous) => previous.map(({ result: _r, note: _n, ...rest }) => rest))
  }

  /**
   * One file at a time rather than in parallel: the codecs and the PDF writer
   * are single-threaded here anyway, and one at a time is what lets the count
   * in the button mean something.
   *
   * `chosen` is for a tool that lets some of what is loaded be picked out. The
   * rest keep whatever they had.
   *
   * Says whether it came to its end. Clear and a changed setting stop it, and
   * then nothing it made is shown.
   */
  async function run(
    work: (item: Item, say: Job['say']) => Promise<{ result?: Output; note?: string }>,
    label: string,
    chosen: Item[] = items,
  ): Promise<boolean> {
    if (chosen.length === 0) return false
    return job.start(label, async ({ say }) => {
      setError(null)
      // Every chosen file starts with nothing, so one that fails has no answer
      // rather than its old one. Left in place, that would have Download quietly
      // hand back the bytes from the settings before last.
      const done = new Map<string, { result?: Output; note?: string }>(
        chosen.map((item) => [item.id, {}]),
      )
      const failed = await eachFile(
        chosen,
        (item) => item.name,
        async (item, index) => {
          if (chosen.length > 1) say(t.progress(index + 1, chosen.length))
          done.set(item.id, await work(item, say))
        },
      )
      return () => {
        setItems((previous) =>
          previous.map((item) => {
            const outcome = done.get(item.id)
            if (outcome === undefined) return item
            const { result: _old, note: _said, ...base } = item
            return { ...base, ...outcome }
          }),
        )
        setError(failed)
      }
    })
  }

  const results = items.flatMap((item) => (item.result ? [item.result] : []))

  async function download(): Promise<void> {
    await once(async () => {
      if (results.length === 1) save(results[0]!.blob, results[0]!.name)
      else await saveAll(results)
    })
  }

  return {
    items,
    /**
     * The file, when it is the only one. Page 3 of one document is not page 3
     * of the next, so pages are only ever picked out of this.
     */
    only: items.length === 1 ? items[0] : undefined,
    results,
    busy: job.busy,
    error,
    setError,
    add,
    open,
    clear,
    remove,
    forget,
    run,
    download,
  }
}

export type Batch = ReturnType<typeof useBatch>

/**
 * A result belongs to the settings that produced it, so every setting drops
 * them. Leaving one on screen after a slider moves would caption it with the
 * old size and hand the old bytes to Download.
 *
 * So a tool lists here what its results are made with. What an effect hands
 * back is called when one of these changes and not when the tool opens, and a
 * layout effect does it before the screen is drawn again.
 */
export function useForgetOnChange({ forget }: Batch, settings: readonly unknown[]): void {
  useLayoutEffect(() => forget, settings)
}

/**
 * The frame of a tool that works through a batch. Unless the tool says
 * otherwise it takes a pile of PDFs, and Clear and the error bar are the batch's.
 */
export function BatchWorkspace({
  batch,
  ...own
}: { batch: Batch } & Partial<WorkspaceProps> & Pick<WorkspaceProps, 'tool'>) {
  const t = useT()
  return (
    <Workspace
      accept=".pdf"
      onFiles={batch.add}
      loaded={batch.items.length > 0}
      add={t.batch.add}
      count={t.batch.count(batch.items.length)}
      onClear={batch.clear}
      busy={batch.busy}
      error={batch.error}
      {...own}
    />
  )
}

/** Hands over what the last run made, and is only there when it made something. */
export function Download({ batch }: { batch: Batch }) {
  const t = useT()
  if (batch.results.length === 0) return null
  return (
    <Button onClick={() => void batch.download()}>
      <DownloadIcon />
      {t.batch.download(batch.results.length)}
    </Button>
  )
}

/**
 * How the footer of such a tool ends: what is still to be said, the files that
 * are ready, and the button that makes them.
 */
export function Actions({
  batch,
  busy = batch.busy,
  label,
  onRun,
  children,
}: {
  batch: Batch
  /** What is going on, for a tool that has more to do than the runs of its batch. */
  busy?: string | null
  label: string
  onRun: () => Promise<void>
  children?: ReactNode
}) {
  return (
    <>
      <Spacer />
      {children}
      <Download batch={batch} />
      <Button variant="primary" onClick={() => void onRun()} disabled={busy !== null}>
        {busy ?? label}
      </Button>
    </>
  )
}

/**
 * What is loaded and what became of it. Deliberately a list rather than the
 * thumbnail grid the single-document tools use: rendering a page of every file
 * in a folder of fifty costs more than it tells anyone.
 */
export function FileList({
  batch,
  className = 'mx-auto max-w-[720px] p-5 sm:p-8',
}: {
  batch: Batch
  /** Layout is the caller's, since this sits inside their column as often as on its own. */
  className?: string
}) {
  const t = useT()
  const about = ({ bytes, result, note }: Item) =>
    note ?? (result ? dotted(t.batch.done, humanSize(result.size)) : humanSize(bytes.length))
  return (
    <ul className={`flex flex-col gap-2 ${className}`}>
      {batch.items.map((item) => (
        <li
          key={item.id}
          className="border-line bg-raised flex items-center gap-3 rounded-card border px-3 py-2"
        >
          <span className="text-body min-w-0 flex-1 truncate" title={item.name}>
            {item.name}
          </span>
          <span className="text-muted text-caption shrink-0 text-right tabular-nums">
            {about(item)}
          </span>
          <button
            type="button"
            aria-label={`${t.remove} ${item.name}`}
            onClick={() => batch.remove(item.id)}
            className="text-muted hover:text-ink grid h-6 w-6 shrink-0 place-items-center rounded-inner touch:h-10 touch:w-10"
          >
            <CrossIcon />
          </button>
        </li>
      ))}
    </ul>
  )
}
