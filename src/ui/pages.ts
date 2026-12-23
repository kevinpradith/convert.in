import { useLayoutEffect, useState } from 'react'
import { drawPages } from '../core/pdf-to-images.ts'
import type { Item } from './batch.tsx'
import { newId } from './files.ts'
import { useT } from './i18n.ts'
import { useJob } from './job.ts'

export interface Page {
  id: string
  /** 1-based, matching what the page is called everywhere a person sees it. */
  number: number
  url: string
  caption: string
}

/**
 * The pages of the one document a tool has open, drawn when it arrives and gone
 * along with it.
 *
 * Drawing takes a while, and by the end of it another document can have taken
 * its place, a second one can have joined it, or none may be left. Pages that
 * still turned up then would show one file while the tool works on another.
 */
export function usePages(
  item: Item | undefined,
  fail: (reason: string) => void,
  maxPx?: number,
): { pages: Page[]; busy: string | null } {
  const t = useT()
  const { busy, start, stop } = useJob(fail)
  const [pages, setPages] = useState<Omit<Page, 'caption'>[]>([])

  useLayoutEffect(() => {
    if (!item) return
    let drawn: typeof pages = []
    void start(t.reading, async ({ signal, say }) => {
      const urls = await drawPages(item.bytes, {
        maxPx,
        signal,
        onPage: (number, total) => say(t.progress(number, total)),
      })
      drawn = urls.map((url, index) => ({ id: newId(), number: index + 1, url }))
      return () => setPages(drawn)
    })
    return () => {
      stop()
      for (const page of drawn) URL.revokeObjectURL(page.url)
      setPages([])
    }
  }, [item?.id])

  return { pages: pages.map((page) => ({ ...page, caption: t.page(page.number) })), busy }
}
