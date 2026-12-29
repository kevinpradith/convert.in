import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist'
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { checkSize } from './images-browser.ts'
import { fetchPart, PartMissing } from './parts.ts'

/*
  Configured here rather than at start-up. pdf.js is the largest thing this app
  imports, and naming it in the entry module put the whole of it in the first
  response, for every visitor, including the ones who only ever read the page.
  This module is already the only door to pdf.js and is only reached from a
  tool that rasterises, so the worker is set the moment that door opens and not
  a moment earlier.
*/
GlobalWorkerOptions.workerSrc = workerSrc

/**
 * Browser-only: pdf.js rasterises through a real <canvas>. The page-level tools
 * in ./pdf-pages.ts stay portable; only rendering needs a DOM.
 */

export interface RenderOptions {
  /** 1 = 72dpi. 2 is a good screen default, 4 is roughly print quality. */
  scale?: number
  type?: 'image/png' | 'image/jpeg'
  /** JPEG only, 0..1. */
  quality?: number
  /** 1-based page numbers; omit for every page. */
  pages?: number[]
  /** Called after each page, so a caller can show how far along it is. */
  onPage?: (done: number, total: number) => void
}

/**
 * Where vite.config.ts puts the pdf.js runtime assets. They are fetched only
 * when a document needs them, and pdf.js merely warns when it cannot find them,
 * so leaving these unset does not fail loudly: it renders scanned pages blank
 * and CJK text as missing glyphs. Resolving against document.baseURI rather
 * than a leading slash keeps the app working when it is served from a
 * subdirectory, which is what base: './' in the Vite config is for.
 */
const asset = (name: string): string => new URL(`pdfjs/${name}/`, document.baseURI).href

/**
 * What has to be there before a document is opened. After failing to load its
 * worker once, pdf.js never tries again, and a page whose decoder is missing
 * comes out blank with nothing said. The two decoders are a quarter of the
 * worker's size, so they come along with it rather than being looked for in
 * every document.
 */
const NEEDED = [workerSrc, `${asset('wasm')}jbig2.wasm`, `${asset('wasm')}openjpeg.wasm`]

/**
 * pdf.js takes ownership of the buffer it is handed and detaches it, which
 * silently empties the caller's Uint8Array. Hand it a copy instead.
 */
export async function loadDoc(file: Uint8Array): Promise<PDFDocumentProxy> {
  await Promise.all(NEEDED.map(fetchPart))
  return getDocument({
    data: file.slice(),
    // JBIG2 and JPEG 2000, the two encodings a scanner reaches for.
    wasmUrl: asset('wasm'),
    // Adobe's character maps, shipped in the binary form pdf.js prefers.
    cMapUrl: asset('cmaps'),
    cMapPacked: true,
    // The fourteen fonts a PDF may name without carrying them.
    standardFontDataUrl: asset('standard_fonts'),
    iccUrl: asset('iccs'),
  }).promise
}

/**
 * Release the document and its worker slot. The teardown lives on the loading
 * task rather than on the document, so callers should not reach for it directly.
 */
export function closeDoc(doc: PDFDocumentProxy): Promise<void> {
  return doc.loadingTask.destroy()
}

/**
 * pdf.js draws what it can. Where a font's character map did not arrive it puts
 * the reason in the font's place, leaves out all the text set in it and goes
 * on, so the page has to be asked. The words are Chrome's, Firefox's and
 * Safari's for a fetch that failed, and Chrome's are also what pdf.js says when
 * the server answers without the file.
 */
const NOT_FETCHED = /failed to fetch|networkerror|load failed/i

function checkFonts(page: PDFPageProxy): void {
  for (const [, font] of page.commonObjs) {
    if (typeof font === 'string' && NOT_FETCHED.test(font)) throw new PartMissing(font)
  }
}

export async function renderPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  scale = 1,
): Promise<HTMLCanvasElement> {
  const page = await doc.getPage(pageNumber)
  const viewport = page.getViewport({ scale })
  const width = Math.ceil(viewport.width)
  const height = Math.ceil(viewport.height)
  // A poster-sized page at 300 dpi runs past what a canvas will hold, and past
  // it the browser hands back transparent black instead of an error. Saying so
  // is the difference between "try a lower dpi" and a folder of blank images.
  checkSize(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  await page.render({ canvas, viewport }).promise
  checkFonts(page)
  return canvas
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('canvas could not be encoded'))),
      type,
      quality,
    )
  })
}

/** Rasterise a PDF to one image per page. */
export async function pdfToImages(file: Uint8Array, options: RenderOptions = {}): Promise<Blob[]> {
  const { scale = 2, type = 'image/png', quality = 0.92, pages, onPage } = options
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('scale must be a number > 0')

  const doc = await loadDoc(file)
  try {
    const numbers = pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1)
    const images: Blob[] = []
    for (const pageNumber of numbers) {
      if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > doc.numPages) {
        throw new Error(`page ${pageNumber} is out of range (document has ${doc.numPages} pages)`)
      }
      const canvas = await renderPage(doc, pageNumber, scale)
      images.push(await canvasToBlob(canvas, type, type === 'image/jpeg' ? quality : undefined))
      onPage?.(images.length, numbers.length)
      // Free the backing store now rather than waiting for GC; a 40-page render
      // otherwise holds every full-size canvas in memory at once.
      canvas.width = 0
      canvas.height = 0
    }
    return images
  } finally {
    await closeDoc(doc)
  }
}

/**
 * Small preview of a page, long edge capped at `maxPx`.
 * The caller owns the returned object URL and must revoke it.
 */
export async function renderThumbnail(
  doc: PDFDocumentProxy,
  pageNumber: number,
  maxPx = 240,
): Promise<string> {
  const base = (await doc.getPage(pageNumber)).getViewport({ scale: 1 })
  const canvas = await renderPage(doc, pageNumber, maxPx / Math.max(base.width, base.height))
  const blob = await canvasToBlob(canvas, 'image/png')
  canvas.width = 0
  canvas.height = 0
  return URL.createObjectURL(blob)
}
