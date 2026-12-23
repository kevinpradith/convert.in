import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { canvasToBytes } from '../../core/canvas.ts'
import { signPdf } from '../../core/pdf-sign.ts'
import { CORNERS, type Corner } from '../../core/pdf-stamp.ts'
import { pageCount } from '../../core/pdf-pages.ts'
import { Actions, BatchWorkspace, FileList, pdfOf, useBatch, useForgetOnChange } from '../batch.tsx'
import { FilePicker } from '../Dropzone.tsx'
import { Spacer } from '../Workspace.tsx'
import { Button, Field, Notice, PlusIcon, Segmented, Select, Slider } from '../kit.tsx'
import { useT } from '../i18n.ts'
import { message, readBytes, toBlob } from '../files.ts'

const SIGNATURE_ACCEPT = '.png,.jpg,.jpeg'

/**
 * The drawing surface, in device pixels. Wider than it is tall because that is
 * the shape of a signature, and large enough that the drawn line still has
 * detail once it is scaled down to 150pt on the page.
 */
const PAD_WIDTH = 900
const PAD_HEIGHT = 300

type Source = 'draw' | 'image'

export function Sign() {
  const t = useT()
  const batch = useBatch()
  const [source, setSource] = useState<Source>('draw')
  const [drawn, setDrawn] = useState(false)
  const [uploaded, setUploaded] = useState<{ bytes: Uint8Array; url: string } | null>(null)
  const [position, setPosition] = useState<Corner>('bottom-right')
  const [width, setWidth] = useState(150)
  const [page, setPage] = useState('')
  /**
   * Pages of the one document, so a page can be picked. Zero once a second file
   * arrives: page 3 of one contract is not page 3 of the next, and the honest
   * offer across a pile is the last page of each.
   */
  const [pages, setPages] = useState(0)
  const pad = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const loaded = batch.items.length > 0
  useForgetOnChange(batch, [source, uploaded, position, width, page])

  useLayoutEffect(() => {
    if (!batch.only) return
    let wanted = true
    pageCount(batch.only.bytes).then(
      (count) => wanted && setPages(count),
      (failure: unknown) => wanted && batch.setError(message(failure)),
    )
    return () => {
      wanted = false
      setPages(0)
      setPage('')
    }
  }, [batch.only?.id])

  // The pad is a new and blank one each time it comes onto the screen.
  useLayoutEffect(() => () => setDrawn(false), [loaded, source])

  function context(): CanvasRenderingContext2D | null {
    return pad.current?.getContext('2d') ?? null
  }

  /**
   * Pointer events rather than mouse or touch: one set of handlers covers a
   * mouse, a finger and a stylus, and a stylus is what most people sign with.
   */
  function start(event: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = pad.current
    const ink = context()
    if (!canvas || !ink) return
    // What is on the pad is no state React knows of, so this is said by hand.
    batch.forget()
    // Capture, so a stroke that leaves the canvas mid-signature still lands.
    canvas.setPointerCapture(event.pointerId)
    drawing.current = true
    ink.lineWidth = 5
    ink.lineCap = 'round'
    ink.lineJoin = 'round'
    ink.strokeStyle = '#111111'
    ink.beginPath()
    const { x, y } = at(event, canvas)
    ink.moveTo(x, y)
  }

  /** Pointer position in canvas pixels, which the CSS size does not give. */
  function at(event: ReactPointerEvent<HTMLCanvasElement>, canvas: HTMLCanvasElement) {
    const box = canvas.getBoundingClientRect()
    return {
      x: ((event.clientX - box.left) / box.width) * canvas.width,
      y: ((event.clientY - box.top) / box.height) * canvas.height,
    }
  }

  function extend(event: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = pad.current
    const ink = context()
    if (!drawing.current || !canvas || !ink) return
    const { x, y } = at(event, canvas)
    ink.lineTo(x, y)
    ink.stroke()
    if (!drawn) setDrawn(true)
  }

  function stop() {
    drawing.current = false
  }

  function wipe() {
    const canvas = pad.current
    context()?.clearRect(0, 0, canvas?.width ?? 0, canvas?.height ?? 0)
    setDrawn(false)
    batch.forget()
  }

  async function upload([file]: File[]) {
    if (!file) return
    batch.setError(null)
    try {
      const bytes = await readBytes(file)
      if (uploaded) URL.revokeObjectURL(uploaded.url)
      setUploaded({ bytes, url: URL.createObjectURL(toBlob(bytes, file.type)) })
    } catch (failure) {
      batch.setError(message(failure))
    }
  }

  /** The signature as PNG bytes, whichever way it was made. */
  async function signature(): Promise<Uint8Array | null> {
    if (source === 'image') return uploaded?.bytes ?? null
    const canvas = pad.current
    if (!canvas || !drawn) return null
    // The canvas never gets a background, so the PNG carries the ink on
    // transparency and the page shows through around the strokes.
    return canvasToBytes(canvas, 'image/png')
  }

  async function run() {
    let mark: Uint8Array | null
    try {
      mark = await signature()
    } catch (failure) {
      batch.setError(message(failure))
      return
    }
    if (mark === null) {
      batch.setError(t.sign.needSignature)
      return
    }
    await batch.run(async (item) => {
      const signed = await signPdf(item.bytes, {
        signature: mark,
        position,
        width,
        ...(page === '' ? {} : { pages: [Number(page) - 1] }),
      })
      return { result: pdfOf(item, 'signed', signed) }
    }, t.sign.working)
  }

  return (
    <BatchWorkspace
      tool="sign"
      batch={batch}
      controls={
        <Segmented
          aria-label={t.tools.sign.label}
          value={source}
          onChange={setSource}
          options={[
            { value: 'draw', label: t.sign.draw },
            { value: 'image', label: t.sign.upload },
          ]}
        />
      }
      footer={
        <>
          <Field label={t.sign.where}>
            <Select
              value={position}
              onChange={setPosition}
              options={CORNERS.map((corner) => ({ value: corner, label: corner }))}
            />
          </Field>
          {pages > 0 ? (
            <Field label={t.sign.onPage}>
              <Select
                value={page}
                onChange={setPage}
                options={[
                  { value: '', label: t.sign.lastPage },
                  ...Array.from({ length: pages }, (_, i) => ({
                    value: String(i + 1),
                    label: t.page(i + 1),
                  })),
                ]}
              />
            </Field>
          ) : (
            <span className="text-muted text-caption">{t.batch.lastPageEach}</span>
          )}
          <Field label={t.sign.width}>
            <Slider value={width} onChange={setWidth} min={40} max={400} />
          </Field>
          <Actions batch={batch} label={t.sign.run} onRun={run} />
        </>
      }
    >
      <div className="mx-auto flex max-w-[640px] flex-col gap-4 p-5 sm:p-8">
        {/* Said next to the control rather than in a footnote: someone reaching
            for this is often about to rely on it meaning more than it does. */}
        <Notice>{t.sign.notCrypto}</Notice>

        {source === 'draw' ? (
          <>
            <canvas
              ref={pad}
              width={PAD_WIDTH}
              height={PAD_HEIGHT}
              aria-label={t.sign.drawHere}
              onPointerDown={start}
              onPointerMove={extend}
              onPointerUp={stop}
              onPointerCancel={stop}
              className="ring-line bg-surface aspect-[3/1] w-full touch-none rounded-card ring-1"
            />
            <div className="flex items-center gap-3">
              <span className="text-muted text-caption">{t.sign.drawHere}</span>
              <Spacer />
              <Button variant="ghost" onClick={wipe} disabled={!drawn}>
                {t.sign.clearDrawing}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <FilePicker accept={SIGNATURE_ACCEPT} onFiles={upload}>
              <Button>
                <PlusIcon />
                {t.sign.upload}
              </Button>
            </FilePicker>
            {uploaded && (
              <img
                src={uploaded.url}
                alt=""
                className="ring-line bg-surface max-h-40 rounded-card object-contain p-2 ring-1"
              />
            )}
          </div>
        )}

        <FileList batch={batch} className="" />
      </div>
    </BatchWorkspace>
  )
}
