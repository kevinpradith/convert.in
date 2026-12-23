# How it is built

Why things are the way they are, for anyone reading or changing the source. Nothing here is
needed to use the tools.

## One core, two ways in

`src/core/` takes bytes and returns bytes, and does not know whether a page or a terminal is
asking. That is why the window and the command line can run the same code: both are thin
layers on top of it.

Some jobs are done in one place only, so that they cannot be done in two ways:

| Where                              | What goes through it                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `assemblePages` in `pdf-pages.ts`  | Merge, select, split, reorder, duplicate and delete: each is a list of pages in an order |
| `openPdf` in `pdf-security.ts`     | Every PDF that is worked on                                                              |
| `embedPicture` in `pdf-picture.ts` | Every picture that goes into a PDF, so that its colours come along                       |
| `canvas.ts`                        | Every canvas that is read back, since not all of them tell the truth                     |
| `parts.ts`                         | Every tool, codec and decoder fetched later, so that a failed download is called one     |
| `eachFile` in `pile.ts`            | Every pile of files, so that one bad file costs only itself                              |

## Pictures

### Colours

A camera or a good screen knows stronger colours than the web does, and a picture saved in
them says so in a profile. The codecs hand out the numbers and drop the profile, and
without it the same numbers are a paler picture. So a conversion works the profile into the
pixels (`colour.ts`) and writes plain sRGB. A picture that goes into a PDF keeps its
numbers, and its profile becomes its colour space there.

This follows profiles made of a curve for each channel and a matrix, such as Display P3 and
Adobe RGB. In a conversion, a profile made of a table, which belongs to a printer or a
scanner, leaves the numbers as they are.

### What a canvas gives back

In the window, the browser opens a picture and a canvas hands out its pixels. That is fast,
and a browser knows more formats than the codecs here, but it is not exact:

- A canvas keeps a colour multiplied by how solid it is, so the colour of a half
  transparent pixel comes back rounded.
- Drawings give a computer away, so some browsers change what a page reads back: the lowest
  bits, or in Firefox with `privacy.resistFingerprinting` all of it.

So a picture with transparency is read by the project's own codec, and so is every picture
in a browser that does not give a small test card back as it was drawn. Some things only a
canvas can do: GIF, BMP, ICO and SVG, and drawing the pages of a PDF. In a browser that
hides it, those end in a sentence instead of a file full of noise.

### The first frame of an animation

A browser takes the first frame of an animated WebP by itself. The WebP decoder here refuses
the whole file, so `firstFrame` in `image-meta.ts` lifts the first frame out and hands it
over as a still picture, which then goes to its place on the canvas of the animation.

## PDFs

### The page a reader sees, not the page the file describes

A page carries a MediaBox saying how big the sheet is and, often, a CropBox saying how much
of it to show. A 600-point page cropped to its middle 300 is a 300-point page to everybody
but the file itself, and neither box has to start at the origin. `visibleBox` answers that
question once, and `info`, `watermark`, `number`, `sign` and `resize` all ask it. The same
goes for `/Rotate`: a page stored sideways is measured the way it is looked at. Get either
wrong, and the page number lands on a part of the sheet nobody can see.

### One sheet for every page

A document put together from a scan, an export and a downloaded form can hold three page
sizes. That is fine on screen and a nuisance on paper. `resize`, and **Sheet** in Organize,
put every page on one: the content is scaled to fit and centred, never stretched or cropped,
and annotations move with it. By default the sheet turns to match each page, so a landscape
chart does not end up between two white bands.

### Bookmarks come with their pages

The table of contents of a PDF is a tree beside the pages, and every entry names its page by
reference. Copying pages into a new document leaves those references pointing at nothing, so
`assemblePages` builds the tree again from the pages that came across. Merging lays the
trees end to end. An entry whose page was left out is dropped. That it is missing gets
noticed; that it jumps to the wrong chapter would not.

### Redaction that removes what it covers

A black rectangle drawn over a paragraph hides nothing: the text underneath can still be
selected and copied. What this project can do, and prove, is to stop the page being text.
Each page is drawn as a picture, the rectangles are painted onto it, and the document is
built again from the pictures, without the old objects and without the metadata.

The price is that nobody can search or select the text any more, and that the file is
usually larger. The browser suite checks the claim on the bytes: no text can be extracted
from any page, and the words are nowhere in the file.

### Smaller, and otherwise the same

`compress` writes the JPEGs inside a document again at a lower quality, and nothing else. The
document goes on saying what the numbers in a picture mean and which way up it stands. So a
picture is written with as many channels as it had, and it is neither turned nor put into
other colours on the way.

## The first paint

Sizes are gzipped and from December 2026. `npm run build` prints today's.

- **The headline is in the HTML.** `scripts/prerender.mts` writes it into `dist/index.html`
  with the component the app itself uses, so the first screen needs no script. The
  stylesheet is in there as well, and the whole response is about 13 kB.
- **The app waits for the page.** `boot.js` asks for it (84 kB) on `load`, or after two
  seconds if something never arrives. It is a file of its own because the policy allows no
  inline script.
- **Everything else comes when it is needed:** a tool when it is opened, a codec when a
  picture asks for it. pdf-lib (244 kB) has a chunk to itself in `vite.config.ts`, so
  converting a picture does not fetch it. pdf.js (132 kB, and 378 kB for its worker) comes
  with the tools that show pages. The largest part is the AVIF encoder, 1.1 MB.
- **Two typefaces, both cut down and served from here.** The italic is used in the headline
  only, so its file holds the 22 characters the two languages need there, in 7 kB.
  `test/display-font.test.ts` fails when a new headline needs another one.

## The interface

The window is glass over a photograph of a sky: white at partial opacity, so it takes its
colour from what is behind it. That is also why there is one palette and no dark one. The
single accent, `#0d6ee0`, marks what a person can act on, and has a contrast of 4.86:1
against white. `prefers-reduced-transparency` makes the glass solid,
`prefers-contrast: more` darkens borders and secondary text, and `prefers-reduced-motion`
takes the movement out.

Type follows the text styles of macOS, 11 to 21 pixels with 13 for body text, and one step
larger on a phone. The golden ratio sets a few of the sizes: the largest step is 13 x 1.618,
and the icon of an empty tool is 40 inside 64.

| Width           | Shape                                                      |
| --------------- | ---------------------------------------------------------- |
| below 640 px    | Edge to edge, two pages side by side on a phone            |
| 640 to 1,023 px | A floating window, with the tools behind a **Menu** button |
| from 1,024 px   | The list of tools stays open                               |

The menu is the same list in a `<dialog>` opened with `showModal()`, which brings the focus
trap, Escape and the return of the focus without any code here. On a touch screen buttons
and fields are 44 pixels high, and the button that removes a page is always there, since
there is no hover to reveal it.

### What the tools share

A tool says what it does and which settings it has. The rest exists once, in `src/ui/`:

| Where                              | What it holds                                                                     |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| `Workspace.tsx`                    | The frame: files dropped anywhere, the empty state, the bars at the head and foot |
| `useBatch` in `batch.tsx`          | A pile of files: reading them, the run, its results and what went wrong           |
| `useForgetOnChange` in `batch.tsx` | The settings a result was made with. When one of them changes, the result goes    |
| `usePages` in `pages.ts`           | The pages of a document, drawn small                                              |
| `useSelection` in `PageGrid.tsx`   | Which tiles are picked, by hand or as a range such as `1-3,7`                     |
| `kit.tsx`                          | The controls. A `Field` gives its caption to the control inside it as its name    |

A new tool starts with its id in `TOOL_IDS` in `Sidebar.tsx`. The type check then asks for
the rest: its mark, its texts in both languages and its component.

## Limits

- **No OCR.** Tesseract would fit: it runs as WebAssembly, under Apache-2.0. But it fetches
  its language data from another server, or this project would have to ship it for every
  language.
- **No Office formats.** Turning a `.docx` into a PDF takes LibreOffice on a server, and
  there is no server.
- **Compressing stops at the pictures.** Fonts and page contents stay as they are.
  Ghostscript and MuPDF do more, and both are under the AGPL, whose terms would then reach
  this whole project.
- **No worker around pdf-lib.** A very large job freezes the tab while it runs.
- **A JPEG goes into a PDF byte for byte, everything else without loss.** pdf-lib takes JPEG
  and PNG, so the other formats become a PNG on the way.
- **Scaling, but no cropping.** Choosing which part of a picture to keep would need an
  interface of its own.
- **Watermarks and page numbers are Latin-1 only.** They use the Helvetica that PDF readers
  bring along, so no font has to be shipped. Other text is refused with a message.
- **Form fields stay behind when pages are copied,** which merging, selecting and splitting
  do. The page takes a field's box along, but not the form that gives it a name and a value.
- **Restrictions do not survive an edit.** A file that opens without a password but forbids
  printing, for example, opens in every tool here, and what comes out forbids nothing.
- **A signature is a picture.** It proves neither who signed nor that nothing was changed. A
  digital signature needs a certificate and is another feature.
- **Splitting takes one document.** A pile of them would be folders of folders with no
  obvious names.
- **Pages cannot be picked across a pile** in the window: page 3 of one document is not page
  3 of the next. At the prompt, `--pages` is read for each document by itself.
- **The darkest tones of a JPEG XL are read a shade too dark.** Its decoder is off by one
  level out of 255 there. The files written here are exact.

---

[Back to the README](../README.md)
