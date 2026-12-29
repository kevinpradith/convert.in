"""Drive the built app in a real browser, served with the headers it ships with.

    npm run build
    npm run audit:fixtures -- ./fixtures
    python3 test/browser/suite.py dist ./fixtures

Serving dist/ with the exact contents of public/_headers is the point: the
Content-Security-Policy is part of what is under test, not scaffolding around
it. A policy that only looks strict in a config file is worth nothing, and one
the app cannot actually live under gets quietly relaxed later.

Requires playwright (with "python3 -m playwright install chromium") and pypdf.
Exits non-zero on the first failing expectation, so it drops straight into CI.
"""
import base64
import functools
import http.server
import io
import pathlib
import re
import struct
import sys
import threading
import zlib

from playwright.sync_api import TimeoutError, sync_playwright
from pypdf import PdfReader, PdfWriter
from pypdf._encryption import PasswordType

DIST = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'dist')
FIXTURES = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else 'fixtures')
PORT = 8931
BASE = f'http://127.0.0.1:{PORT}/'

ok, bad = [], []


def check(condition, label):
    (ok if condition else bad).append(label)
    print(('  PASS  ' if condition else '  FAIL  ') + label)


# --------------------------------------------------------------------------
# the server, carrying the production headers


def headers_from(path):
    """Read public/_headers, which is the same policy vercel.json declares."""
    found = {}
    for line in pathlib.Path(path).read_text().splitlines():
        match = re.match(r'^ {2}([A-Za-z-]+): (.*)$', line)
        # Strict-Transport-Security is meaningless over http and would only
        # poison the test browser's profile for the next run.
        if match and match.group(1) != 'Strict-Transport-Security':
            found.setdefault(match.group(1), match.group(2))
    return found


def serve(directory, headers):
    class Handler(http.server.SimpleHTTPRequestHandler):
        def end_headers(self):
            for key, value in headers.items():
                self.send_header(key, value)
            super().end_headers()

        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(
        ('127.0.0.1', PORT), functools.partial(Handler, directory=str(directory))
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


# --------------------------------------------------------------------------
# fixtures the browser needs and the Node suite does not


def png_file(width, height, kind, raw, more=b''):
    """The chunks of a PNG around rows that already carry their filter byte."""
    def chunk(name, body):
        return (
            struct.pack('>I', len(body))
            + name
            + body
            + struct.pack('>I', zlib.crc32(name + body))
        )

    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, kind, 0, 0, 0))
        + (chunk(b'gAMA', more) if more else b'')
        + chunk(b'IDAT', zlib.compress(raw))
        + chunk(b'IEND', b'')
    )


def png(width, height, grey, alpha=None, noisy=False):
    """A real PNG, built here so the suite needs no image library.

    With `alpha` given, the left half of every row is opaque and the right half
    is fully transparent, which is what makes the JPEG path testable: JPEG has
    nowhere to put an alpha channel, so those pixels have to land on something.

    With `noisy`, every pixel differs from its neighbours. A flat colour is the
    wrong fixture for anything about compression: it encodes down to a few
    hundred bytes whatever quality is asked for, so a re-encode cannot beat it
    and a correct compressor rightly declines to try.
    """
    if noisy:
        raw = b''.join(
            b'\x00' + b''.join(
                bytes([(x * 7 + y * 3) % 256, (x * 3 + y * 11) % 256, (x ^ y) % 256])
                for x in range(width)
            )
            for y in range(height)
        )
    elif alpha is None:
        raw = b''.join(b'\x00' + bytes([grey, grey, grey]) * width for _ in range(height))
    else:
        row = b''.join(
            bytes([grey, grey, grey, 255 if x < width // 2 else 0]) for x in range(width)
        )
        raw = b''.join(b'\x00' + row for _ in range(height))

    return png_file(width, height, 6 if alpha else 2, raw)


# Every degree of transparency there is, sixteen colours of each.
VEILED = bytes(value for at in range(64 * 64)
               for value in (at * 37 % 256, at * 101 % 251, at * 199 % 241, at % 256))


def veiled_png(gamma=None):
    rows = b''.join(b'\x00' + VEILED[at:at + 256] for at in range(0, len(VEILED), 256))
    return png_file(64, 64, 6, rows, struct.pack('>I', gamma) if gamma else b'')


def pixels(data):
    """What is in a PNG with eight bits a channel, with alpha or without, read
    here rather than by the browser: a canvas is what is being checked."""
    step = {b'\x08\x02': 3, b'\x08\x06': 4}.get(data[24:26])
    if step is None:
        return b''
    row = int.from_bytes(data[16:20]) * step
    at, packed = 8, b''
    while at < len(data):
        size, name = struct.unpack('>I4s', data[at:at + 8])
        packed += data[at + 8:at + 8 + size] if name == b'IDAT' else b''
        at += size + 12
    raw, rows, above = zlib.decompress(packed), b'', bytes(row)
    for start in range(0, len(raw), row + 1):
        line = bytearray(raw[start + 1:start + 1 + row])
        for x, up in enumerate(above):
            left, corner = (line[x - step], above[x - step]) if x >= step else (0, 0)
            nearest = min((left, up, corner), key=lambda one: abs(left + up - corner - one))
            line[x] = (line[x] + (0, left, up, (left + up) // 2, nearest)[raw[start]]) % 256
        above = bytes(line)
        rows += above
    return rows


def sideways(jpeg):
    """The same JPEG with an EXIF orientation tag saying "turn me a quarter".

    Built by hand rather than with an image library, which is also the point:
    the tag is a few bytes bolted to the front of the file, and every format
    this app writes to drops it. If the pixels are not turned on the way
    through, a photo taken sideways converts sideways.
    """
    entry = struct.pack('<HHIHH', 0x0112, 3, 1, 6, 0)   # orientation = 6
    tiff = b'II' + struct.pack('<HI', 42, 8) + struct.pack('<H', 1) + entry + b'\x00' * 4
    payload = b'Exif\x00\x00' + tiff
    app1 = b'\xff\xe1' + struct.pack('>H', len(payload) + 2) + payload
    return jpeg[:2] + app1 + jpeg[2:]


# A 1x1 GIF, the shortest valid one there is. GIF matters here because it is a
# format the browser decodes and the WebAssembly codecs do not, so converting
# one proves the browser's own decoder is being reached.
TINY_GIF = base64.b64decode('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7')

# Four pixels, three of them see-through, as this project's own encoder wrote them.
DOTS = bytes([200, 100, 50, 7, 20, 220, 90, 60, 90, 30, 240, 150, 255, 200, 10, 255])
TINY_WEBP = base64.b64decode('UklGRkAAAABXRUJQVlA4TDQAAAAvAUAAEB8gECAmRGtSIFEgQFQY'
                             '1+KPkIDo1llshzkCAaJMozBR4hnELhMK0jZgUXcj+h8P')
# What an animation shows first when they come up on its right half.
MOVING = bytes(8) + DOTS[:8] + bytes(8) + DOTS[8:]


def moving_webp():
    """Twice as wide as the dots, which are on the right first and then on the left."""
    def chunk(name, body):
        return name + struct.pack('<I', len(body)) + body

    def frame(x):
        # Half the way to its corner, one less than its size, how long it stays.
        place = b''.join(value.to_bytes(3, 'little') for value in (x // 2, 0, 1, 1, 100))
        return chunk(b'ANMF', place + b'\x02' + TINY_WEBP[12:])

    return chunk(b'RIFF', b'WEBP' + chunk(b'VP8X', bytes([0x12, 0, 0, 0, 3, 0, 0, 1, 0, 0]))
                 + chunk(b'ANIM', bytes(6)) + frame(2) + frame(0))


# SVG is the one format where the file is markup rather than pixels, so it is the
# one place a document could try to become code. Three ways in: a script element,
# an event handler attribute, and an external reference. An <img> runs none of
# them by specification, which is exactly why the decoder uses one, and this
# fixture is what keeps that true if anyone ever reaches for innerHTML or
# <object> to fix an unrelated bug.
HOSTILE_SVG = (
    '<?xml version="1.0"?>'
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">'
    '<script>window.__ran = true</script>'
    '<rect width="40" height="40" fill="green" onload="window.__ran = true"/>'
    '<image href="http://example.invalid/beacon.png" width="1" height="1"/>'
    '</svg>'
).encode()


def cjk_pdf():
    """CJK text behind a named Adobe CMap, the one thing that makes pdf.js go
    and fetch from cMapUrl. Nothing else in the app exercises that path."""
    content = b'BT /F1 24 Tf 20 100 Td <65E5 672C 8A9E> Tj ET\n'
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] '
        b'/Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >>',
        b'<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular '
        b'/Encoding /UniJIS-UCS2-H /DescendantFonts [5 0 R] >>',
        b'<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular '
        b'/CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> '
        b'/FontDescriptor 7 0 R /DW 1000 >>',
        b'<< /Length %d >>\nstream\n' % len(content) + content + b'endstream',
        b'<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 4 '
        b'/FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 '
        b'/CapHeight 700 /StemV 80 >>',
    ]
    out = bytearray(b'%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b'%d 0 obj\n' % number + body + b'\nendobj\n'
    start = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1)
    for offset in offsets:
        out += b'%010d 00000 n \n' % offset
    out += b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (
        len(objects) + 1,
        start,
    )
    return bytes(out)


def talkative_pdf():
    """A PDF that names its author twice over: once in the information
    dictionary a reader shows, and again in an XMP packet, which is the copy
    that survives most "cleaning" and which nothing displays."""
    content = b'BT /F1 12 Tf 20 100 Td (hello) Tj ET\n'
    xmp = (
        b'<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>'
        b'<x:xmpmeta xmlns:x="adobe:ns:meta/">a.person</x:xmpmeta>'
        b'<?xpacket end="w"?>'
    )
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R /Metadata 7 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] '
        b'/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
        b'<< /Length %d >>\nstream\n' % len(content) + content + b'endstream',
        b'<< /Title (Q3 layoffs draft) /Author (a.person) '
        b'/Creator (Microsoft Word for Office 365) /Company (Acme Holdings) >>',
        b'<< /Type /Metadata /Subtype /XML /Length %d >>\nstream\n' % len(xmp)
        + xmp
        + b'\nendstream',
    ]
    out = bytearray(b'%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b'%d 0 obj\n' % number + body + b'\nendobj\n'
    start = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1)
    for offset in offsets:
        out += b'%010d 00000 n \n' % offset
    out += b'trailer\n<< /Size %d /Root 1 0 R /Info 6 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (
        len(objects) + 1,
        start,
    )
    return bytes(out)


def long_pdf():
    """Enough in it that something else can happen while it is read: more pages
    than the other documents have, and more objects than are read in one go."""
    writer, out = PdfWriter(), io.BytesIO()
    for _ in range(12):
        writer.add_blank_page(width=200, height=200)
    for _ in range(120):
        writer.add_outline_item('An entry', 0)
    writer.write(out)
    return out.getvalue()


# Runs as a real same-origin script. Anything driven through page.evaluate goes
# in over the automation channel, which is exempt from CSP and would report a
# pass whatever the policy said.
PROBE_JS = """(async () => {
  const out = { wasm: null, eval: null };
  try {
    await WebAssembly.instantiate(new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
    out.wasm = 'ok';
  } catch (e) { out.wasm = String(e); }
  try { (0, eval)('1+1'); out.eval = 'ran'; } catch (e) { out.eval = 'blocked'; }
  window.__csp = out;
})();
"""
PROBE_HTML = '<!doctype html><meta charset=utf-8><title>csp probe</title>' \
             '<script src="./__csp-probe.js"></script>'


def main():
    for required in ('index.html', 'pdfjs/wasm', 'pdfjs/cmaps'):
        if not (DIST / required).exists():
            sys.exit(f'{DIST / required} is missing. Run "npm run build" first.')
    if not (FIXTURES / 'plain.pdf').exists():
        sys.exit(f'{FIXTURES}/plain.pdf is missing. Run "npm run audit:fixtures -- {FIXTURES}" first.')

    (FIXTURES / 'cjk.pdf').write_bytes(cjk_pdf())
    (FIXTURES / 'talkative.pdf').write_bytes(talkative_pdf())
    (FIXTURES / 'long.pdf').write_bytes(long_pdf())
    # One name changed inside a real encryption dictionary, and the streams it
    # covers stop being covered. The byte-level proof that this leaves a
    # readable document behind lives in test/encryption-audit.py; here it only
    # has to be a file the tool must refuse to call protected.
    (FIXTURES / 'half-sealed.pdf').write_bytes(
        (FIXTURES / 'open-only.pdf').read_bytes().replace(b'/StmF /StdCF', b'/StmF /Identity', 1))
    (FIXTURES / 'grey.png').write_bytes(png(240, 180, 40))
    (FIXTURES / 'pale.png').write_bytes(png(180, 240, 200))
    (FIXTURES / 'half-clear.png').write_bytes(png(120, 80, 30, alpha=True))
    (FIXTURES / 'solid.png').write_bytes(png(64, 64, 0, noisy=True))
    (FIXTURES / 'veiled.png').write_bytes(veiled_png())
    (FIXTURES / 'veiled-linear.png').write_bytes(veiled_png(gamma=100_000))
    (FIXTURES / 'tiny.gif').write_bytes(TINY_GIF)
    (FIXTURES / 'moving.webp').write_bytes(moving_webp())
    (FIXTURES / 'hostile.svg').write_bytes(HOSTILE_SVG)
    # Big enough that the PDF built from it lands over the smallest size limit
    # the compressor offers, which is what gives that ladder somewhere to go.
    (FIXTURES / 'noisy.png').write_bytes(png(700, 500, 0, noisy=True))
    # Two names a plain sort puts the wrong way round, at two widths, so the
    # page order can be read back off the finished PDF.
    (FIXTURES / 'shot2.png').write_bytes(png(40, 20, 90))
    (FIXTURES / 'shot10.png').write_bytes(png(80, 20, 90))
    (DIST / '__csp-probe.js').write_text(PROBE_JS)
    (DIST / '__csp-probe.html').write_text(PROBE_HTML)

    server = serve(DIST, headers_from('public/_headers'))
    try:
        run()
    finally:
        server.shutdown()
        (DIST / '__csp-probe.js').unlink(missing_ok=True)
        (DIST / '__csp-probe.html').unlink(missing_ok=True)

    print(f'\n== {len(ok)} passed, {len(bad)} failed ==')
    for failure in bad:
        print('   FAILED:', failure)
    sys.exit(1 if bad else 0)


def opened(browser, tool, script=''):
    """A page of its own, where nothing has been fetched yet, on one tool."""
    page = browser.new_page()
    page.add_init_script(script)
    page.goto(BASE, wait_until='networkidle')
    page.get_by_role('button', name=tool).click()
    return page, page.locator('main > div:not(.hidden)')


def said(place):
    try:
        place.wait_for(timeout=20000)
    except TimeoutError:
        return ''
    return place.inner_text()


def draw(page, pad):
    """A stroke the way a person would make it, which is the only way the canvas
    ever gets any ink: there is no programmatic path into it."""
    pad.wait_for(timeout=30000)
    box = pad.bounding_box()
    page.mouse.move(box['x'] + 40, box['y'] + box['height'] / 2)
    page.mouse.down()
    for step in range(1, 12):
        page.mouse.move(box['x'] + 40 + step * (box['width'] - 80) / 11,
                        box['y'] + box['height'] / 2 + (20 if step % 2 else -20))
    page.mouse.up()


# Whatever takes a tool a while goes through one of these, so closing the gate
# at some of them holds it up half way, for as long as something else has to
# happen first. The addresses of what the page keeps in memory are written down
# along the way.
GATE = """
  const gate = (window.gate = {
    closed: [],
    waiting: [],
    held: new Set(),
    open() {
      this.closed = []
      for (const go of this.waiting.splice(0)) go()
    },
  })
  const wrap = (owner, name, around) => {
    const real = owner[name]
    owner[name] = function (...how) {
      return around(() => real.apply(this, how), how)
    }
  }
  const hold = (owner, name) =>
    wrap(owner, name, (go, [, wait]) =>
      gate.closed.includes(name) && !(name === 'setTimeout' && wait)
        ? new Promise((done) => gate.waiting.push(() => done(go())))
        : go(),
    )
  hold(Blob.prototype, 'arrayBuffer')
  hold(window, 'fetch')
  hold(window, 'setTimeout')
  hold(Worker.prototype, 'postMessage')
  hold(HTMLCanvasElement.prototype, 'toBlob')
  wrap(URL, 'createObjectURL', (go) => {
    const url = go()
    gate.held.add(url)
    return url
  })
  wrap(URL, 'revokeObjectURL', (go, [url]) => {
    gate.held.delete(url)
    go()
  })
"""

# A picker is gone while a tool is reading, but files can be dropped at any time.
DROP = """(tool, files) => {
  const dataTransfer = new DataTransfer()
  for (const [name, bytes] of files)
    dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), (at) => at.charCodeAt(0))], name))
  tool.firstElementChild.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }))
}"""

# What comes late changes the screen once more, so this waits until nothing does.
QUIET = """(tool) => new Promise((done) => {
  let still = setTimeout(done, 400)
  new MutationObserver(() => {
    clearTimeout(still)
    still = setTimeout(done, 400)
  }).observe(tool, { subtree: true, childList: true, characterData: true, attributes: true })
  setTimeout(done, 20000)
})"""

# All that can be set, by the words it goes by. A box in a form does nothing
# until the form is sent.
SETTINGS = """(tool) => Object.fromEntries(
  [...tool.querySelectorAll('select, input:not([type=file]), [role=radio][aria-checked=false]')]
    .filter((it) => !it.form)
    .map((it) => [
      it.ariaLabel ||
        it.closest('label')?.innerText ||
        [it.closest('[role=group]')?.ariaLabel, it.role && it.innerText].filter(Boolean).join(': '),
      it,
    ]),
)"""


class Window:
    """The app on a page of its own, where a tool can be held up in its work."""

    def __init__(self, browser, tool):
        self.page, self.current = opened(browser, tool, GATE)
        self.offered = self.button(re.compile('^Download'))
        self.clear = self.button('Clear').first
        self.tool(tool)

    def tool(self, name):
        self.page.get_by_role('button', name=name).first.click()
        self.current.locator('input[type=file]').first.wait_for(state='attached')

    def button(self, name):
        return self.current.get_by_role('button', name=name, exact=True)

    def drop(self, *names):
        self.current.evaluate(DROP, [
            [name, base64.b64encode((FIXTURES / name).read_bytes()).decode()] for name in names])

    def meanwhile(self, first, *then, at=('fetch', 'setTimeout', 'postMessage', 'toBlob')):
        """Does the rest while the first is held up where it gets to one of
        these, and hands back what the last of it said."""
        self.page.evaluate('(at) => { gate.closed = at }', list(at))
        first()
        self.page.wait_for_function('() => gate.waiting.length')
        told = [one() for one in then]
        self.page.evaluate('gate.open()')
        return told[-1]

    def quiet(self):
        self.current.evaluate(QUIET)


def the_document_on_the_screen(browser):
    """Reading a document and working on it take a while, and by the end of it
    another one can be open, or none."""
    app = Window(browser, 'Redact PDF')
    pictures = app.current.locator('img')
    boxes = app.button(re.compile('^Remove this box'))

    app.meanwhile(lambda: app.drop('long.pdf'), lambda: app.drop('plain.pdf'))
    app.quiet()
    check(pictures.count() == 3, f'redaction shows the document opened last ({pictures.count()})')
    cover = app.button('Cover the whole page').first
    cover.click()
    app.meanwhile(app.button('Redact').click, cover.click)
    app.quiet()
    check((boxes.count(), app.offered.count()) == (2, 0),
          f'a box drawn while it works leaves nothing to download ({boxes.count()})')
    app.current.get_by_role('textbox').fill('page 1')
    app.meanwhile(app.button('Black out every match').click, lambda: app.drop('cjk.pdf'))
    app.quiet()
    check((pictures.count(), boxes.count()) == (1, 0),
          f'and another document has none of the boxes of the one before it ({boxes.count()})')
    told = app.meanwhile(lambda: app.drop('cjk.pdf'), app.clear.click,
                         lambda: said(app.current.get_by_text('Drop a PDF here')), at=['toBlob'])
    app.quiet()
    check((told, pictures.count()) == ('Drop a PDF here', 0),
          f'and a document that was cleared is gone at once and for good ({told!r})')

    app.tool('PDF to images')
    app.meanwhile(lambda: app.drop('long.pdf'), lambda: app.drop('plain.pdf'), at=['arrayBuffer'])
    app.quiet()
    told = app.current.get_by_text(' pages').first.inner_text()
    check((pictures.count(), told) == (3, 'plain.pdf \u00b7 3 pages'),
          f'pages to be saved are of the document that is named ({told!r}, {pictures.count()})')
    app.clear.click()

    app.tool('Organize PDF')
    app.meanwhile(lambda: app.drop('long.pdf'), lambda: app.drop('plain.pdf'))
    app.quiet()
    app.drop('cjk.pdf')
    app.quiet()
    first = app.current.get_by_role('checkbox').first.get_attribute('aria-label')
    check((first, pictures.count()) == ('long \u00b7 1', 16),
          f'pages come once and in the order they were dropped in ({first!r}, {pictures.count()})')
    app.meanwhile(lambda: app.drop('plain.pdf'), app.clear.click, lambda: app.drop('long.pdf'))
    said(app.current.get_by_text(re.compile(r'^([3-9]|1\d) of 12')))
    app.drop('cjk.pdf')
    app.quiet()
    check(pictures.count() == 13, f'and only of those dropped since Clear ({pictures.count()})')
    app.clear.click()

    # Page 3 of one document is not page 3 of the next, so with two of them there
    # are no pages to choose from, and with one there are.
    choice = app.current.get_by_role('combobox', name='Page', exact=True)
    for tool, choices in (('Stamp PDF', pictures), ('Sign PDF', choice)):
        app.tool(tool)
        app.meanwhile(lambda: app.drop('long.pdf'), lambda: app.drop('plain.pdf'))
        app.quiet()
        check(choices.count() == 0,
              f'{tool} has no pages to pick from in two documents ({choices.count()})')
        app.button('Remove long.pdf').click()
        app.quiet()
        alone = choices.count()
        app.drop('cjk.pdf')
        app.quiet()
        check((alone > 0, choices.count()) == (True, 0),
              f'and those of one until there is another ({alone}, {choices.count()})')
        app.clear.click()

    app.tool('Convert images')
    to = app.current.get_by_role('combobox', name='To')
    app.drop('grey.png')
    to.select_option('webp')
    app.meanwhile(app.button('Convert 1 to WEBP').click, lambda: to.select_option('png'))
    app.quiet()
    check((app.offered.count(), app.button('Convert 1 to PNG').is_enabled()) == (0, True),
          'a picture still on its way to one format is not offered as another')
    again = app.button('Convert 1 to PNG')
    told = app.meanwhile(again.click, app.clear.click, lambda: app.drop('grey.png'), lambda: said(again))
    app.quiet()
    check((told, app.offered.count()) == ('Convert 1 to PNG', 0),
          f'and one that comes after Clear need not wait for it ({told!r})')
    app.clear.click()

    app.tool('Protect PDF')
    password = app.current.locator('[type=password]').first
    app.drop('long.pdf')
    password.fill('first')
    again = app.button('Lock PDF')
    app.meanwhile(again.click, lambda: password.fill('second'))
    app.quiet()
    check((app.offered.count(), password.input_value()) == (0, 'second'),
          'a password typed while another one locks the file is kept, and that file is not')
    told = app.meanwhile(again.click, app.button('Remove long.pdf').click,
                         lambda: app.drop('long.pdf'), lambda: said(again))
    app.quiet()
    check((told, app.offered.count()) == ('Lock PDF', 0),
          f'taking away the only file is as good as Clear ({told!r})')
    app.clear.click()

    kept = app.page.evaluate('[...gate.held]')
    check(not kept, f'and nothing that is gone from the screen stays in memory ({len(kept)})')
    app.page.close()


def the_settings_on_the_screen(browser):
    """A result was made with settings, and the moment one of them is something
    else there is nothing to download any more."""
    app = Window(browser, 'Redact PDF')

    def turn(control):
        kind = control.evaluate('(it) => it.type')
        if kind == 'select-one':
            control.select_option(index=control.evaluate('(it) => (it.selectedIndex + 1) % it.length'))
        elif kind == 'range':
            control.press('ArrowLeft')
        elif kind in ('checkbox', 'button'):
            control.click()
        else:
            control.press('7')

    def drops(run, act):
        run()
        app.offered.wait_for(timeout=30000)
        act()
        return app.offered.count() == 0

    def each(tool, run, passed_over=(), **acts):
        """Every setting of a tool once, the last on the screen first, because
        the one at the top decides which others there are."""
        tried = {what: drops(run, act) for what, act in acts.items()}
        while True:
            there = app.current.evaluate_handle(SETTINGS).get_properties()
            left = [name for name in there if name not in tried and name not in passed_over]
            if not left:
                break
            tried[left[-1]] = drops(run, lambda: turn(there[left[-1]].as_element()))
        kept = [name for name, dropped in tried.items() if not dropped]
        check(len(tried) > len(acts) and not kept,
              f'{tool} takes back its files at any of {len(tried)} changes ({kept})')
        print('        ' + ', '.join(tried))

    def clicks(*names):
        return lambda: [app.button(name).first.click() for name in names]

    app.drop('plain.pdf')
    app.button('Cover the whole page').first.click()
    each('Redact PDF', clicks('Redact'), ['Word or phrase to black out'],
         box=clicks('Cover the whole page'), no_box=app.button(re.compile('^Remove this')).last.click)

    app.tool('Stamp PDF')
    app.drop('plain.pdf')
    each('Stamp PDF', clicks('Save PDF'), page=app.current.get_by_role('checkbox').first.click)

    app.tool('Sign PDF')
    app.drop('plain.pdf')
    pad = app.current.locator('canvas')

    def mark(name='grey.png'):
        if pad.count():
            return draw(app.page, pad)
        app.current.locator('input[type=file]').last.set_input_files(str(FIXTURES / name))
        app.quiet()

    def sign():
        mark()
        clicks('Sign PDF')()

    each('Sign PDF', sign, stroke=mark, no_stroke=app.button('Clear').last.click)
    app.current.get_by_role('radio', name='Use an image').click()
    check(drops(sign, lambda: mark('pale.png')), 'and at another picture of a signature')
    app.current.get_by_role('radio', name='Draw').click()
    clicks('Sign PDF')()
    blank = [said(app.current.get_by_role('alert'))]
    sign()
    app.clear.click()
    app.drop('cjk.pdf')
    of_page = app.current.get_by_role('combobox', name='Page', exact=True).input_value()
    clicks('Sign PDF')()
    blank.append(said(app.current.get_by_role('alert')))
    check(blank == ['Draw a signature first, or bring an image of one.'] * 2,
          f'a pad that comes back blank is not a signature ({blank})')
    check(of_page == '', f'nor is the page of one document picked in the next ({of_page!r})')

    app.tool('Protect PDF')
    app.drop('plain.pdf')
    password = app.current.locator('[type=password]').first

    def lock():
        password.fill('one')
        clicks('Lock PDF')()

    each('Protect PDF', lock)

    app.tool('Compress PDF')
    app.drop('scan.pdf')
    each('Compress PDF', clicks('Compress'))

    app.tool('Convert images')
    app.drop('grey.png')
    app.current.get_by_role('combobox', name='To').select_option('jpeg')
    each('Convert images', clicks(re.compile(r'^Convert 1 to')))
    app.page.close()


# What a browser that guards against tracking makes of a value on its way back
# from a canvas, as Firefox, Brave and WebKit have it in their sources.
NOISE = 'value ^ (at * 7919 & 255)'  # Firefox with privacy.resistFingerprinting
A_BIT = 'at % 4 < 3 ? value ^ 1 : value'  # Brave, and Firefox otherwise: no alpha
A_LITTLE = 'value && value + 3'  # Safari at most, alpha as well

GUARD = """
  window.__guard = (value, at) => %s
  const read = CanvasRenderingContext2D.prototype.getImageData
  CanvasRenderingContext2D.prototype.getImageData = function (...box) {
    const got = read.apply(this, box)
    const dots = new Uint32Array(got.data.buffer)
    // Firefox does nothing to a canvas of a single colour.
    if (dots.some((dot) => dot !== dots[0]))
      got.data.forEach((value, at) => { got.data[at] = window.__guard(value, at) })
    return got
  }
  const save = HTMLCanvasElement.prototype.toBlob
  HTMLCanvasElement.prototype.toBlob = function (...how) {
    const context = this.getContext('2d')
    context.putImageData(context.getImageData(0, 0, this.width, this.height), 0, 0)
    return save.apply(this, how)
  }
"""


def converted(page, current, file, target='png'):
    """The file that comes down for this picture, or what is said instead."""
    clear = current.get_by_role('button', name='Clear', exact=True)
    if clear.count():
        clear.click()
    current.locator('input[type=file]').set_input_files(str(FIXTURES / file))
    current.get_by_role('combobox', name='To').select_option(target)
    current.get_by_role('button', name=re.compile(r'^Convert \d')).click()
    download = current.get_by_role('button', name=re.compile('^Download'))
    alert = current.get_by_role('alert')
    download.or_(alert).first.wait_for(timeout=20000)
    if alert.count():
        return b'', alert.inner_text()
    with page.expect_download(timeout=20000) as caught:
        download.click()
    return pathlib.Path(caught.value.path()).read_bytes(), ''


def without_a_connection(browser):
    """What a tool has fetched it keeps. The README promises as much: what was
    used goes on without a connection, for as long as the page stays open."""
    page, current = opened(browser, 'Convert images')
    before, told = converted(page, current, 'solid.png', 'webp')
    page.get_by_role('button', name='PDF to images').click()
    current.locator('input[type=file]').set_input_files(str(FIXTURES / 'cjk.pdf'))
    said(current.locator('img').first)

    page.context.set_offline(True)
    current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
    told = said(current.locator('img').nth(2).or_(current.get_by_role('alert')).first)
    check(current.locator('img').count() == 3, f'the pages of a PDF are drawn ({told!r:.60})')
    page.get_by_role('button', name='Convert images').click()
    after, told = converted(page, current, 'solid.png', 'webp')
    check(before == after != b'', f'and a picture converts to the same file ({told!r:.60})')
    page.close()


def by_way_of_a_canvas(browser):
    """A canvas is how a browser hands over the pixels of a picture, and it does
    not always hand over what was on it."""
    page, current = opened(browser, 'Convert images')
    saved, told = converted(page, current, 'veiled.png')
    check(pixels(saved) == VEILED,
          f'every colour under every degree of transparency survives ({told!r:.60})')
    # This one says that its numbers are amounts of light, which the browser
    # follows and no codec here does.
    saved, told = converted(page, current, 'veiled-linear.png')
    lifted = max((new - old for at, (new, old) in enumerate(zip(pixels(saved), VEILED))
                  if VEILED[at | 3] == 255), default=0)
    check(lifted > 40, f'and the browser is believed about what they mean ({lifted} levels)')
    saved, told = converted(page, current, 'moving.webp')
    check(pixels(saved) == MOVING, f'an animation is what it shows first ({told!r:.60})')
    page.close()

    hidden = 'this browser hides what a page draws'
    page, current = opened(browser, 'Convert images', GUARD % NOISE)
    saved, told = converted(page, current, 'veiled.png')
    check(pixels(saved) == VEILED,
          f'where a canvas gives out noise, a PNG goes past it ({told!r:.60})')
    saved, told = converted(page, current, 'moving.webp')
    check(pixels(saved) == MOVING, f'and so does an animation ({told!r:.60})')
    saved, told = converted(page, current, 'tiny.gif')
    check(hidden in told and not saved, f'a GIF cannot, and that is said ({told!r:.60})')

    page.get_by_role('button', name='Sign PDF').click()
    current.locator('input[type=file]').first.set_input_files(str(FIXTURES / 'plain.pdf'))
    draw(page, current.get_by_label('Sign here'))
    current.get_by_role('button', name='Sign PDF', exact=True).click()
    told = said(current.get_by_role('alert'))
    check(hidden in told, f'a signature drawn here is not stamped as noise ({told[:50]!r})')

    for name in ('PDF to images', 'Redact PDF'):
        page.get_by_role('button', name=name).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        told = said(current.get_by_role('alert'))
        check(hidden in told and current.locator('img').count() == 0,
              f'nor does {name} make noise out of pages ({told[:50]!r})')

    # Sorting pages needs no pictures of them.
    page.get_by_role('button', name='Organize PDF').click()
    current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
    told = said(current.get_by_role('alert'))
    check(hidden in told and current.locator('img').count() == 0,
          f'pages without a preview say why ({told[:50]!r})')
    current.get_by_role('checkbox', name='plain · 2').click()
    current.get_by_role('button', name='Delete selected').click()
    with page.expect_download(timeout=20000) as caught:
        current.get_by_role('button', name='Save PDF', exact=True).click()
    kept = PdfReader(caught.value.path()).pages
    check([one.extract_text().strip() for one in kept] == ['page 1', 'page 3'],
          f'and can be sorted by their numbers ({len(kept)} pages)')

    page.evaluate('window.__guard = (value) => value')
    page.get_by_role('button', name='Convert images').click()
    saved, told = converted(page, current, 'tiny.gif')
    check(len(saved) > 0, f'once the site is allowed to look, the GIF converts ({told!r:.60})')
    page.close()

    for changed, how in (('by a bit', A_BIT), ('by a little', A_LITTLE)):
        page, current = opened(browser, 'Convert images', GUARD % how)
        for file in ('solid.png', 'veiled.png'):
            saved, told = converted(page, current, file)
            check(pixels(saved) == pixels((FIXTURES / file).read_bytes()),
                  f'where a canvas is off {changed}, {file} is not ({told!r:.60})')
        saved, told = converted(page, current, 'tiny.gif')
        check(len(saved) > 0, f'and a GIF is not turned away for it ({told!r:.60})')
        page.close()


def lost_parts(browser):
    """Everything behind the first screen is fetched when it is first needed, so
    a connection that drops meets somebody with a file in hand. The file is not
    to blame then, nothing may wait for ever or come out blank, and once the
    connection is back, trying again has to be enough.
    """
    # The HTML standard has a browser ask again for a script that did not
    # arrive. Chrome 158 does; Chrome 154 remembered the failure until the page
    # was reloaded, which is why the message names both ways out.
    page = browser.new_page()
    page.goto(BASE)
    page.route('**/lost.js', lambda route: route.fulfill(content_type='text/javascript'))
    # The route added last is asked first.
    page.route('**/lost.js', lambda route: route.abort(), times=1)
    asks_again = page.evaluate("""() => {
      const get = () => import('/lost.js').then(() => true, () => false)
      return get().then(get)
    }""")
    page.close()

    lost = 'a part of convert.in could not be loaded'
    for name, file, part, target in (
        ('Convert images', 'grey.png', 'assets/encode-*.js', 'webp'),
        # The JPEG encoder does not say that it failed to start.
        ('Convert images', 'grey.png', 'assets/*.wasm', 'jpeg'),
        # The PNG one says it, and never starts again.
        ('Convert images', 'grey.png', 'assets/*.wasm', 'png'),
        # What a canvas would spoil needs its decoder, whatever it is to become.
        ('Convert images', 'veiled.png', 'assets/squoosh_png*.wasm', 'webp'),
        # These two wait for their threads, however long that takes.
        ('Convert images', 'grey.png', 'assets/*.worker-*', 'avif'),
        ('Convert images', 'grey.png', 'assets/*.worker-*', 'jxl'),
        # Not to be taken for a picture that is as small as it gets.
        ('Compress PDF', 'scan.pdf', 'assets/mozjpeg_dec-*', None),
        # pdf.js asks for its worker once in the life of a page,
        ('PDF to images', 'plain.pdf', 'assets/pdf.worker*', None),
        # and leaves out what it has no decoder or character map for.
        ('PDF to images', 'plain.pdf', 'pdfjs/wasm/*', None),
        ('PDF to images', 'cjk.pdf', 'pdfjs/cmaps/*', None),
    ):
        page, current = opened(browser, name)
        files = current.locator('input[type=file]')
        files.wait_for(state='attached')
        alert = current.get_by_role('alert').first
        clear = current.get_by_role('button', name='Clear', exact=True)
        run = current.get_by_role('button', name=re.compile(r'^(Convert \d|Compress$)'))
        result = current.get_by_role('button', name=re.compile('^Download'))

        def attempt():
            if clear.count():
                clear.click()
            files.set_input_files(str(FIXTURES / file))
            if target:
                current.get_by_role('combobox', name='To').select_option(target)
            if name == 'PDF to images':
                return current.locator('img').first
            run.click(timeout=20000)
            return result

        page.route(f'**/{part}', lambda route: route.abort())
        attempt()
        told = said(alert)
        check(lost in told,
              f'{name}{f" to {target}" if target else ""} without {part} says so ({told[:60]!r})')
        page.unroute(f'**/{part}')
        try:
            there = attempt()
            if asks_again or not part.endswith('.js'):
                there.wait_for(timeout=20000)
                check(True, 'and works at the second try')
            else:
                check(lost in said(alert), 'and says so again, in a browser that asks only once')
        except TimeoutError:
            check(False, f'and works at the second try ({said(alert)[:60]!r})')
        page.close()

    page = browser.new_page()
    page.goto(BASE, wait_until='networkidle')
    page.route('**/assets/Clean-*', lambda route: route.abort())
    page.get_by_role('button', name='Clean PDF').click()
    current = page.locator('main > div:not(.hidden)')
    title = current.get_by_role('heading')
    check(said(title) == 'This tool could not be loaded',
          f'a tool that did not arrive says so ({said(title)!r})')
    page.unroute('**/assets/Clean-*')
    current.get_by_role('button', name='Try again').click()
    if asks_again:
        check(said(current.get_by_text('Drop PDFs here')) != '', 'and opens at the second try')
    else:
        check(said(title) == 'This tool could not be loaded',
              'and says so again, in a browser that asks only once')
    page.close()


def run():
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(viewport={'width': 1440, 'height': 900})
        requests, responses, offsite, errors, complaints = [], [], [], [], []
        page.on('request', lambda r: requests.append(r.url))
        page.on('response', lambda r: responses.append(r))
        page.on('requestfinished', lambda r: offsite.append(r.url)
                if not r.url.startswith((BASE, 'blob:', 'data:')) else None)
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('console', lambda m: complaints.append(f'{m.type}: {m.text}')
                if m.type in ('error', 'warning') else None)
        page.goto(BASE, wait_until='networkidle')

        def tool(name):
            page.get_by_role('button', name=name).click()
            # Every tool stays mounted so switching does not throw away loaded
            # pages; only the active one is not display:none.
            return page.locator('main > div:not(.hidden)')

        def saved(action):
            with page.expect_download(timeout=60000) as download:
                action()
            return PdfReader(io.BytesIO(pathlib.Path(download.value.path()).read_bytes()))

        def produced_bytes(scope, run):
            scope.get_by_role('button', name=run, exact=True).click()
            got = scope.get_by_role('button', name=re.compile('^Download'))
            got.wait_for(timeout=180000)
            with page.expect_download(timeout=60000) as download:
                got.click()
            return pathlib.Path(download.value.path()).read_bytes()

        def produced(scope, run):
            """Make the file, then take it. The tools that accept a pile do the
            work first and offer the download after, because one click that
            both works and saves has nowhere to say it made twenty."""
            scope.get_by_role('button', name=run, exact=True).click()
            got = scope.get_by_role('button', name=re.compile('^Download'))
            got.wait_for(timeout=180000)
            with page.expect_download(timeout=60000) as download:
                got.click()
            return PdfReader(io.BytesIO(pathlib.Path(download.value.path()).read_bytes()))

        def all_saved(action, expected, settle=0):
            """saveAll spaces its downloads out, so they arrive one at a time
            rather than together and cannot be caught by expect_download."""
            caught = []

            # A plain function, and the same one both times: Playwright tags the
            # handler it is given, which a built-in method has nowhere to keep,
            # and remove_listener matches on identity.
            def collect(download):
                caught.append(download)

            page.on('download', collect)
            try:
                action()
                for _ in range(60):
                    if len(caught) >= expected:
                        break
                    page.wait_for_timeout(500)
                # Keep listening a moment longer, so a save that should not have
                # happened is counted rather than missed.
                page.wait_for_timeout(settle)
            finally:
                page.remove_listener('download', collect)
            return caught

        print('== the CSP allows WebAssembly and still refuses eval ==')
        probe = browser.new_page()
        probe.goto(BASE + '__csp-probe.html', wait_until='networkidle')
        probe.wait_for_function('() => window.__csp')
        result = probe.evaluate('() => window.__csp')
        probe.close()
        check(result['wasm'] == 'ok',
              f"WebAssembly.instantiate runs under the shipped CSP ({result['wasm']})")
        check(result['eval'] == 'blocked',
              f"eval is still refused, so the relaxation is wasm-only ({result['eval']})")

        print('== convert images ==')
        current = tool('Convert images')

        def convert(file, target):
            """Load one file, pick a format, convert, and return what came down."""
            clear = current.get_by_role('button', name='Clear', exact=True)
            if clear.count():
                clear.click()
            current.locator('input[type=file]').set_input_files(file)
            current.locator('img').first.wait_for(timeout=30000)
            current.get_by_role('combobox', name='To').select_option(target)
            current.get_by_role('button', name=re.compile(r'^Convert \d')).click()
            download = current.get_by_role('button', name=re.compile('^Download'))
            download.wait_for(timeout=120000)
            with page.expect_download(timeout=60000) as caught:
                download.click()
            return pathlib.Path(caught.value.path()).read_bytes()

        source = (FIXTURES / 'grey.png').read_bytes()
        webp = convert(str(FIXTURES / 'grey.png'), 'webp')
        check(webp[:4] == b'RIFF' and webp[8:12] == b'WEBP',
              f'a PNG came back as a real WebP ({webp[:4]!r}...{webp[8:12]!r})')
        check(len(webp) < len(source),
              f'and smaller than it went in ({len(source)} -> {len(webp)} bytes)')
        (FIXTURES / 'converted.webp').write_bytes(webp)

        avif = convert(str(FIXTURES / 'grey.png'), 'avif')
        check(avif[4:8] == b'ftyp' and avif[8:12] in (b'avif', b'avis'),
              f'AVIF is written with an AVIF brand ({avif[4:12]!r})')

        jxl = convert(str(FIXTURES / 'grey.png'), 'jxl')
        check(jxl[:2] == b'\xff\x0a' or jxl[:8] == b'\x00\x00\x00\x0cJXL ',
              f'JPEG XL is written with a JPEG XL signature ({jxl[:8]!r})')

        print('== a format only the browser can read ==')
        from_gif = convert(str(FIXTURES / 'tiny.gif'), 'webp')
        check(from_gif[:4] == b'RIFF' and from_gif[8:12] == b'WEBP',
              "a GIF converts, which no codec here decodes: the browser's own did it")

        print('== transparency, going to a format that has none ==')
        flattened = convert(str(FIXTURES / 'half-clear.png'), 'jpeg')
        check(flattened[:3] == b'\xff\xd8\xff', f'JPEG written ({flattened[:3]!r})')
        # Read the pixels back through the browser, which is the only decoder
        # either side of this test has.
        corner = page.evaluate("""async (bytes) => {
          const blob = new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' });
          const bitmap = await createImageBitmap(blob);
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          canvas.getContext('2d').drawImage(bitmap, 0, 0);
          const at = (x) => [...canvas.getContext('2d').getImageData(x, 4, 1, 1).data].slice(0, 3);
          return { opaque: at(4), wasClear: at(bitmap.width - 4) };
        }""", list(flattened))
        check(all(channel > 240 for channel in corner['wasClear']),
              f"transparent pixels came out white rather than black ({corner['wasClear']})")
        check(all(channel < 80 for channel in corner['opaque']),
              f"and the opaque half is still the colour it was ({corner['opaque']})")

        print('== a photo taken sideways ==')
        landscape = convert(str(FIXTURES / 'grey.png'), 'jpeg')
        (FIXTURES / 'sideways.jpg').write_bytes(sideways(landscape))
        turned = convert(str(FIXTURES / 'sideways.jpg'), 'png')
        width, height = struct.unpack('>II', turned[16:24])
        check((width, height) == (180, 240),
              f'the EXIF quarter turn was applied to the pixels ({width}x{height}, was 240x180)')

        print('== an SVG is data, not code ==')
        page.evaluate('delete window.__ran')
        hostile = convert(str(FIXTURES / 'hostile.svg'), 'png')
        check(hostile[:8] == b'\x89PNG\r\n\x1a\n',
              f'the SVG rasterised to a PNG ({hostile[:4]!r})')
        check(page.evaluate('window.__ran === undefined'),
              'neither its script element nor its onload attribute ran')

        print('== a result belongs to the settings that made it ==')
        # Convert once, then move a setting. The finished file is encoded at the
        # old setting, so leaving it on offer would hand back something the
        # controls no longer describe.
        #
        # Clear first, and not only for tidiness: the SVG from the previous check
        # is still loaded, and two finished files make Download save both, spaced
        # apart. The second lands after this block has moved on and gets caught
        # by whichever expect_download is open next.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'grey.png'))
        current.locator('img').first.wait_for(timeout=30000)
        current.get_by_role('combobox', name='To').select_option('webp')
        current.get_by_role('button', name=re.compile(r'^Convert \d')).click()
        current.get_by_role('button', name=re.compile('^Download')).wait_for(timeout=120000)
        current.get_by_role('slider', name='Quality').fill('30')
        check(current.get_by_role('button', name=re.compile('^Download')).count() == 0,
              'moving the quality slider drops the file made at the old quality')

        # AVIF can be lossless and JPEG cannot. Switching between them has to
        # take the setting back down, or the encoder refuses a request the
        # person has no control left to withdraw.
        current.get_by_role('combobox', name='To').select_option('avif')
        current.get_by_role('checkbox', name='Lossless').check()
        current.get_by_role('combobox', name='To').select_option('jpeg')
        current.get_by_role('button', name=re.compile(r'^Convert \d')).click()
        download = current.get_by_role('button', name=re.compile('^Download'))
        download.wait_for(timeout=120000)
        with page.expect_download(timeout=60000) as caught:
            download.click()
        after = pathlib.Path(caught.value.path()).read_bytes()
        check(after[:3] == b'\xff\xd8\xff',
              f'a lossless AVIF switched to JPEG still writes a JPEG ({after[:3]!r})')

        print('== scaling on the way out ==')
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'grey.png'))
        current.locator('img').first.wait_for(timeout=30000)
        current.get_by_role('combobox', name='To').select_option('png')
        current.get_by_role('spinbutton', name='Width').fill('60')
        current.get_by_role('button', name=re.compile(r'^Convert \d')).click()
        download = current.get_by_role('button', name=re.compile('^Download'))
        download.wait_for(timeout=120000)
        with page.expect_download(timeout=60000) as caught:
            download.click()
        scaled = pathlib.Path(caught.value.path()).read_bytes()
        # Check what arrived before reading numbers out of it. Unpacking the
        # IHDR of a file that is not a PNG reports a nonsense size rather than
        # the real problem, which is that the wrong file was caught.
        check(scaled[:8] == b'\x89PNG\r\n\x1a\n', f'a PNG came down ({scaled[:4]!r})')
        width, height = struct.unpack('>II', scaled[16:24])
        # 240x180 asked to be 60 wide keeps its shape, so the height follows.
        check((width, height) == (60, 45),
              f'the height followed the width rather than being stretched ({width}x{height})')

        print('== picking pages without a mouse ==')
        # Tiles carried a click handler and nothing else, so choosing which
        # images to work on was a mouse-only action. The range box covers whole
        # spans but not "this one and that one".
        current = tool('Convert images')
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / 'grey.png'), str(FIXTURES / 'pale.png')])
        current.locator('img').first.wait_for(timeout=30000)
        run = current.get_by_role('button', name=re.compile(r'^Convert \d'))
        check('Convert 2' in run.inner_text(),
              f'both images are in hand to begin with ({run.inner_text()})')

        tile = current.get_by_role('checkbox', name=re.compile('grey'))
        tile.focus()
        check(tile.evaluate('node => node === document.activeElement'),
              'a tile can hold focus at all')
        tile.press(' ')
        check(tile.get_attribute('aria-checked') == 'true',
              'space picks it out, and says so to anything listening')
        check('Convert 1' in run.inner_text(),
              f'and the work narrows to the one that was picked ({run.inner_text()})')
        tile.press(' ')
        check('Convert 2' in run.inner_text(), 'pressing it again puts it back')
        print('== a double click is still one click ==')
        # The button disables itself, but a click reaches its handler before
        # React has re-rendered it, so both halves of a double click got
        # through. On "Download 2" that was four saves, and it scales with
        # whatever number the button is showing.
        run.click()
        both = current.get_by_role('button', name='Download 2')
        both.wait_for(timeout=120000)

        def twice():
            both.dispatch_event('click')
            both.dispatch_event('click')

        came = all_saved(twice, 2, settle=3000)
        check(len(came) == 2, f'two files were saved, not four ({len(came)}: {came})')

        print('== a picture taken out of the pile ==')
        # The button went on counting a tile that was picked and then removed,
        # and with nothing else picked it did nothing at all when pressed.
        # Another format first, so nothing is left over from the last run.
        current.get_by_role('combobox', name='To').select_option('webp')
        one = current.get_by_role('button', name='Download', exact=True)
        tile.click()
        run.click()
        page.wait_for_timeout(1500)
        check(one.count() == 1, 'only the picked one of the two is converted')
        current.get_by_role('button', name=re.compile('^Remove grey')).click()
        check(one.count() == 0 and current.get_by_role('checkbox', name=re.compile('pale')).count() == 1,
              'taking it out leaves the other, and nothing to download')
        run.click()
        page.wait_for_timeout(1500)
        check(one.count() == 1, 'and the one that is left still converts')

        print('== one picture that will not open ==')
        # It used to take the finished ones with it: nothing to download, and a
        # sentence that did not say which file it was about.
        (FIXTURES / 'broken.png').write_bytes(b'this is not a picture at all\n')
        (FIXTURES / 'cut.png').write_bytes(source[:60])
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / name) for name in ('grey.png', 'broken.png', 'cut.png', 'pale.png')])
        current.locator('img').first.wait_for(timeout=30000)
        run.click()
        told = current.get_by_role('alert')
        told.wait_for(timeout=120000)
        lines = told.inner_text().splitlines()
        check([line.split(':')[0] for line in lines] == ['broken.png', 'cut.png'],
              f'every picture that failed is named, a line for each reason ({lines})')
        check(current.get_by_role('button', name='Download 2').count() == 1,
              'and the pictures before and after it are there to download')

        print('== pictures that only a browser reads ==')
        # Chrome's own words for all four are that the source image could not be
        # decoded. For two of them another browser is the answer.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files([
            {'name': name, 'mimeType': '', 'buffer': start} for name, start in {
                'photo.heic': b'\0\0\0\x18ftypheic\0\0\0\0mif1heic',
                'scan.tif': b'II*\0\x08\0\0\0\0\0',
                'cut.gif': TINY_GIF[:20],
                'cut.svg': b'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect',
            }.items()])
        run.click()
        told.wait_for(timeout=30000)
        page.wait_for_timeout(1000)
        lines = told.inner_text().splitlines()
        elsewhere = 'open this page there, or save the picture as JPEG or PNG first'
        damaged = 'it is damaged, cut short, or in a variant this browser does not handle'
        check(lines == [
            f'photo.heic: this HEIC could not be opened here. Safari reads HEIC: {elsewhere}',
            f'scan.tif: this TIFF could not be opened here. Safari reads TIFF: {elsewhere}',
            f'cut.gif: this GIF could not be read: {damaged}',
            f'cut.svg: this SVG could not be read: {damaged}',
        ], f'each says what can be done about it ({lines})')
        # Left loaded on purpose: the compress check clears this tool itself,
        # and its Clear button only exists while something is in it.

        print('== images to PDF ==')
        current = tool('Images to PDF')
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / 'grey.png'), str(FIXTURES / 'pale.png')])
        current.locator('img').first.wait_for(timeout=30000)
        reader = saved(lambda: current.get_by_role('button', name='Save PDF').click())
        check(len(reader.pages) == 2, f'two images became two pages ({len(reader.pages)})')

        # "shot2" belongs before "shot10". Handed over the other way round, and
        # sorted the way a plain sort would, the album comes out shuffled.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / 'shot10.png'), str(FIXTURES / 'shot2.png')])
        current.locator('img').first.wait_for(timeout=30000)
        reader = saved(lambda: current.get_by_role('button', name='Save PDF').click())
        widths = [round(float(page.mediabox.width)) for page in reader.pages]
        # 40px and 80px, at the 96dpi an image that claims nothing is given.
        check(widths == [30, 60], f'shot2 came before shot10 ({widths})')

        # PDF holds a JPEG or a PNG and nothing else, so a WebP has to be decoded
        # and re-written on the way in rather than refused at the door.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'converted.webp'))
        current.locator('img').first.wait_for(timeout=30000)
        reader = saved(lambda: current.get_by_role('button', name='Save PDF').click())
        check(len(reader.pages) == 1, 'a WebP goes into a PDF as well')

        # All of them or none: a page missing from the middle of an album is not
        # something anybody would notice.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / name) for name in ('grey.png', 'broken.png')])
        current.locator('img').first.wait_for(timeout=30000)
        current.get_by_role('button', name='Save PDF').click()
        told = current.get_by_role('alert')
        told.wait_for(timeout=30000)
        check(told.inner_text().startswith('broken.png: '),
              f'a picture that cannot become a page is named ({told.inner_text()[:70]!r})')

        print('== compressing a PDF ==')
        # A PDF built here from a photographic JPEG, which is the shape a scan has.
        photo = tool('Convert images')
        photo.get_by_role('button', name='Clear', exact=True).click()
        photo.locator('input[type=file]').set_input_files(str(FIXTURES / 'noisy.png'))
        photo.locator('img').first.wait_for(timeout=30000)
        # The footer only exists once something is loaded, and the width left
        # over from the scaling check would shrink this one too.
        photo.get_by_role('spinbutton', name='Width').fill('')
        photo.get_by_role('combobox', name='To').select_option('jpeg')
        photo.get_by_role('slider', name='Quality').fill('95')
        photo.get_by_role('button', name=re.compile(r'^Convert \d')).click()
        got = photo.get_by_role('button', name=re.compile('^Download'))
        got.wait_for(timeout=120000)
        with page.expect_download(timeout=60000) as caught:
            got.click()
        (FIXTURES / 'photo.jpg').write_bytes(pathlib.Path(caught.value.path()).read_bytes())

        current = tool('Images to PDF')
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'photo.jpg'))
        current.locator('img').first.wait_for(timeout=30000)
        with page.expect_download(timeout=60000) as caught:
            current.get_by_role('button', name='Save PDF').click()
        scan = pathlib.Path(caught.value.path()).read_bytes()
        (FIXTURES / 'scan.pdf').write_bytes(scan)

        current = tool('Compress PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'scan.pdf'))
        current.get_by_role('combobox', name='Longest side').wait_for(timeout=30000)
        current.get_by_role('slider', name='Quality').fill('30')
        current.get_by_role('button', name='Compress', exact=True).click()
        save = current.get_by_role('button', name=re.compile('^Download'))
        save.wait_for(timeout=120000)
        with page.expect_download(timeout=60000) as caught:
            save.click()
        smaller = pathlib.Path(caught.value.path()).read_bytes()
        check(len(smaller) < len(scan),
              f'the PDF came back smaller ({len(scan)} -> {len(smaller)} bytes)')
        check(len(PdfReader(io.BytesIO(smaller)).pages) == 1,
              'and still opens with its page intact')

        # Naming the outcome instead of the settings, which is what an upload
        # form asks for. The largest offered limit the file is still over, so
        # the ladder has somewhere to go.
        limit = max(size for size in (200_000, 500_000, 1_000_000) if size < len(scan))
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'scan.pdf'))
        current.get_by_role('combobox', name='Fit under').wait_for(timeout=30000)
        current.get_by_role('combobox', name='Fit under').select_option(str(limit))
        check(current.get_by_role('slider', name='Quality').count() == 0,
              'a limit picks its own settings, so the sliders step aside')
        current.get_by_role('button', name='Compress', exact=True).click()
        save = current.get_by_role('button', name=re.compile('^Download'))
        save.wait_for(timeout=180000)
        with page.expect_download(timeout=60000) as caught:
            save.click()
        fitted = pathlib.Path(caught.value.path()).read_bytes()
        check(len(fitted) <= limit,
              f'the PDF got under the {limit}-byte limit ({len(fitted)})')
        check(len(PdfReader(io.BytesIO(fitted)).pages) == 1, 'and still opens')
        # Put the limit back: a tool keeps its settings across a Clear, and the
        # checks below are about what the plain settings say.
        current.get_by_role('combobox', name='Fit under').select_option('0')

        # A PDF with no pictures in it has nothing to re-encode, and saying so
        # is the difference between an honest tool and one that looks broken.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        current.get_by_role('button', name='Compress', exact=True).click()
        told = current.get_by_text(re.compile('nothing to re-encode'))
        told.wait_for(timeout=60000)
        check(told.count() == 1, 'a text-only PDF is told it has nothing to shrink')
        check(current.get_by_role('button', name=re.compile('^Download')).count() == 0,
              'and is offered no download, because there is no new file')

        # The whole point of taking a pile: two go in, two come out, and the
        # button says which of the two it is rather than quietly doing one.
        (FIXTURES / 'scan-copy.pdf').write_bytes(scan)
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / 'scan.pdf'), str(FIXTURES / 'scan-copy.pdf')])
        current.get_by_role('button', name='Compress', exact=True).click()
        pair = current.get_by_role('button', name='Download 2')
        pair.wait_for(timeout=180000)
        came = all_saved(pair.click, 2)
        check(len(came) == 2, f'both files came down from one click ({len(came)})')
        check(sorted(d.suggested_filename for d in came)
              == ['scan-compressed.pdf', 'scan-copy-compressed.pdf'],
              f'each keeps its own name ({sorted(d.suggested_filename for d in came)})')

        print('== signing a PDF ==')
        current = tool('Sign PDF')
        current.locator('input[type=file]').first.set_input_files(str(FIXTURES / 'plain.pdf'))
        draw(page, current.get_by_label('Sign here'))
        signed = produced(current, 'Sign PDF')
        check(len(signed.pages) == 3, f'the signed file still has three pages ({len(signed.pages)})')
        # Every page of this fixture already carries an empty /XObject dict, so
        # the question is what is inside it, not whether the key is there.
        def drawings(page):
            return sorted(page.get('/Resources', {}).get('/XObject', {}).keys())

        check(len(drawings(signed.pages[2])) == 1,
              f'the drawing landed on the last page ({drawings(signed.pages[2])})')
        check(drawings(signed.pages[0]) == [] and drawings(signed.pages[1]) == [],
              'and on neither of the others, which nobody asked for')

        print('== PDF to images ==')
        current = tool('PDF to images')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        current.locator('img').first.wait_for(timeout=30000)
        page.wait_for_timeout(1000)
        check(current.locator('img').count() == 3,
              f'three page thumbnails rendered ({current.locator("img").count()})')
        ink = page.evaluate("""() => {
          const img = document.querySelector('main > div:not(.hidden) img');
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const context = canvas.getContext('2d');
          context.drawImage(img, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let dark = 0;
          for (let i = 0; i < pixels.length; i += 4) if (pixels[i] < 200) dark++;
          return dark;
        }""")
        check(ink > 50, f'the page rendered with ink on it rather than blank ({ink} dark pixels)')

        # The rasterising tools go through pdf.js, which words a locked file its
        # own way. Whichever tool someone picked, the sentence has to be the one
        # the rest of the app uses.
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'open-only.pdf'))
        told = current.get_by_role('alert')
        told.wait_for(timeout=30000)
        check('password protected' in told.inner_text(),
              f'a locked file is refused in the app\'s own words ({told.inner_text()!r})')
        check('No password given' not in told.inner_text(),
              'rather than in the words of the library underneath')

        print('== a named Adobe CMap is fetched rather than silently missing ==')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'cjk.pdf'))
        page.wait_for_timeout(4000)
        cmaps = [r for r in requests if '/pdfjs/cmaps/' in r]
        check(any('UniJIS-UCS2-H' in url for url in cmaps),
              f'pdf.js fetched the CMap the document names ({[c.rsplit("/", 1)[-1] for c in cmaps]})')
        unanswered = [r.url for r in responses if '/pdfjs/' in r.url and r.status != 200]
        check(not unanswered, f'every pdf.js asset request was answered ({unanswered})')

        print('== organize ==')
        current = tool('Organize PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        current.locator('img').first.wait_for(timeout=30000)
        check(current.locator('img').count() == 3,
              f'three pages shown ({current.locator("img").count()})')

        # One document that will not open used to keep out the ones behind it.
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / 'open-only.pdf'), str(FIXTURES / 'plain.pdf')])
        told = current.get_by_role('alert')
        told.wait_for(timeout=30000)
        check(told.inner_text().startswith('open-only.pdf: this PDF is password protected'),
              f'a locked document is named ({told.inner_text()[:70]!r})')
        check(current.locator('img').count() == 6,
              f'and the one after it is there ({current.locator("img").count()} pages)')
        current.get_by_role('button', name='Clear', exact=True).click()

        print('== stamp ==')
        current = tool('Stamp PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        current.locator('img').first.wait_for(timeout=30000)
        current.get_by_role('textbox', name='Text', exact=True).fill('CONFIDENTIAL')
        reader = produced(current, 'Save PDF')
        check(len(reader.pages) == 3, f'the stamped file still has three pages ({len(reader.pages)})')
        check('CONFIDENTIAL' in reader.pages[0].extract_text(), 'the watermark text is on the page')

        # Two at once has no page grid to pick from, so every page of each is
        # stamped and the tool says as much instead of rendering fifty previews
        # nobody is going to click.
        current.get_by_role('button', name='Clear', exact=True).click()
        # Not both.pdf: that one is encrypted, and a locked file is a different
        # complaint than the one this check is about.
        current.locator('input[type=file]').set_input_files(
            [str(FIXTURES / 'plain.pdf'), str(FIXTURES / 'scan.pdf')])
        told = current.get_by_text(re.compile('Every page of every file'))
        told.wait_for(timeout=30000)
        check(current.locator('img').count() == 0,
              f'no thumbnails were rendered for the pile ({current.locator("img").count()})')
        current.get_by_role('button', name='Save PDF', exact=True).click()
        pair = current.get_by_role('button', name='Download 2')
        pair.wait_for(timeout=180000)
        came = all_saved(pair.click, 2)
        check(len(came) == 2, f'both stamped files came down ({len(came)})')

        print('== a page that is stored sideways ==')
        # A page with /Rotate 90 is what comes out of a scanner fed the short
        # way, and it is the case where the corner the file stores and the
        # corner the reader sees are not the same one. Drawing into the stored
        # corner puts the number on the wrong edge, running up the side.
        turned = PdfWriter()
        turned.add_blank_page(width=400, height=600)
        turned.pages[0].rotate(90)
        with open(FIXTURES / 'sideways.pdf', 'wb') as handle:
            turned.write(handle)

        current = tool('Stamp PDF')
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'sideways.pdf'))
        current.get_by_role('radio', name='Page numbers').click()
        # Large, so the ink is unmistakable once the page is rasterised small.
        current.get_by_role('textbox', name='Format').fill('8888')
        current.get_by_role('spinbutton', name='Size').fill('60')
        current.get_by_role('combobox', name='Position').select_option('bottom-right')
        (FIXTURES / 'sideways-numbered.pdf').write_bytes(produced_bytes(current, 'Save PDF'))

        current = tool('PDF to images')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'sideways-numbered.pdf'))
        current.locator('img').first.wait_for(timeout=30000)
        page.wait_for_timeout(1500)
        where = page.evaluate("""() => {
          const img = document.querySelector('main > div:not(.hidden) img');
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          let dark = 0, sumX = 0, sumY = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            if (pixels[i] > 160) continue;
            const at = i / 4;
            dark++;
            sumX += at % canvas.width;
            sumY += Math.floor(at / canvas.width);
          }
          return { w: canvas.width, h: canvas.height, dark,
                   x: dark ? sumX / dark : -1, y: dark ? sumY / dark : -1 };
        }""")
        check(where['w'] > where['h'],
              f"the turned page renders landscape ({where['w']}x{where['h']})")
        check(where['dark'] > 20, f"the page number is on the page ({where['dark']} dark pixels)")
        # Bottom right of the page as it is looked at. Before this was fixed the
        # ink landed on the left edge, which is what the first half catches.
        check(where['x'] > where['w'] / 2,
              f"the number sits in the right half ({where['x']:.0f} of {where['w']})")
        check(where['y'] > where['h'] / 2,
              f"and in the bottom half ({where['y']:.0f} of {where['h']})")

        print('== a failure in a pile says which file ==')
        # Three files where the middle one is not a PDF at all. The message
        # from the core names the problem; without the file it came from, a
        # folder of forty leaves somebody opening them one at a time.
        (FIXTURES / 'not-really.pdf').write_bytes(b'this is not a PDF at all\n' * 30)
        current = tool('Compress PDF')
        # Emptied first: this tool still holds the pile the compression block
        # left in it, and a run over five files where two are large scans takes
        # long enough to time out waiting for the failure.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files([
            str(FIXTURES / 'plain.pdf'),
            str(FIXTURES / 'not-really.pdf'),
            str(FIXTURES / 'scan.pdf'),
        ])
        current.get_by_role('button', name='Compress', exact=True).click()
        told = current.get_by_role('alert')
        told.wait_for(timeout=120000)
        said = told.inner_text()
        check('not-really.pdf' in said, f'the failure names the file ({said[:70]!r})')
        check('not a PDF' in said or 'damaged' in said, 'and still says what was wrong')
        check(current.get_by_role('button', name=re.compile('^Download')).count() == 1,
              'and the scan behind it was compressed all the same')
        current.get_by_role('button', name='Clear', exact=True).click()

        print('== dropping something a tool cannot use ==')
        # A dropped pile is filtered by name, and a pile that filtered down to
        # nothing used to be dropped on the floor: the file vanished under the
        # pointer and the tool sat there as though nothing had happened. A real
        # drag has to be simulated, because setting the file input directly
        # never reaches the drop handler.
        current = tool('Compress PDF')
        drop = """
          (root, names) => {
            const carried = new DataTransfer()
            for (const name of names) carried.items.add(new File(['minutes'], name))
            const zone = root.querySelector('div') ?? root
            zone.dispatchEvent(new DragEvent('drop', { dataTransfer: carried, bubbles: true }))
          }
        """
        current.evaluate(drop, ['minutes.docx'])
        landed = current.get_by_title('minutes.docx')
        landed.wait_for(timeout=30000)
        check(landed.count() == 1, 'a file the tool cannot use is loaded and named, not swallowed')
        current.get_by_role('button', name='Clear', exact=True).click()

        # The filtering still has to happen when there is something to filter
        # to, or dropping a folder would load every stray file in it.
        current.evaluate(drop, ['notes.docx', 'plain.pdf'])
        current.get_by_title('plain.pdf').wait_for(timeout=30000)
        check(current.get_by_title('notes.docx').count() == 0,
              'a mixed pile still loads only what the tool can use')
        current.get_by_role('button', name='Clear', exact=True).click()

        print('== a page range that will not do ==')
        # The reason used to live in a title attribute, which reaches a mouse
        # and nothing else. A range typed wrongly has to say what is wrong with
        # it where it can be read and announced.
        current = tool('Organize PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        current.locator('img').first.wait_for(timeout=60000)
        box = current.get_by_role('textbox', name='Select pages by number')
        box.fill('3-1')
        box.press('Enter')
        told = current.get_by_role('alert')
        told.wait_for(timeout=15000)
        check('counts backwards' in told.inner_text(),
              f'a backwards range says so, rather than blaming the page count '
              f'({told.inner_text()[:60]!r})')
        check(box.get_attribute('aria-errormessage') == told.get_attribute('id'),
              'and the field points at the message, so it is announced with it')
        box.fill('9')
        box.press('Enter')
        check('out of bounds' in current.get_by_role('alert').inner_text(),
              'a range past the end is still called out of bounds')
        current.get_by_role('button', name='Clear', exact=True).click()

        print('== redaction removes rather than covers ==')
        # A black rectangle drawn over a paragraph hides nothing: PDF renders in
        # layers, so the characters survive underneath, still selectable. This
        # checks the opposite claim, from the bytes out: after redacting, the
        # words are not in the file at all and no text can be extracted from any
        # page, because the pages are no longer text.
        current = tool('Redact PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        current.locator('img').first.wait_for(timeout=60000)
        check(current.locator('img').count() == 3, 'every page is shown to draw on')

        current.get_by_role('textbox', name='Word or phrase to black out').fill('page 2')
        current.get_by_role('button', name='Black out every match').click()
        told = current.get_by_role('status')
        told.wait_for(timeout=60000)
        check('1 match' in told.inner_text(), f'the search found it ({told.inner_text()!r})')

        redacted = produced_bytes(current, 'Redact')
        opened = PdfReader(io.BytesIO(redacted))
        check(len(opened.pages) == 3, f'the document still has its pages ({len(opened.pages)})')
        # Rebuilt at the same physical size, not at the pixel count it was
        # rendered to: 300 x 400 points in, 300 x 400 points out.
        box = opened.pages[0].mediabox
        check(round(float(box.width)) == 300 and round(float(box.height)) == 400,
              f'and their size ({round(float(box.width))}x{round(float(box.height))})')

        text = ''.join(page.extract_text() for page in opened.pages)
        check(text.strip() == '', f'no text can be extracted from any page ({text.strip()[:40]!r})')
        for gone in (b'page 1', b'page 2', b'page 3', b'Audit Source', b'convert.in'):
            check(gone not in redacted, f'{gone.decode()!r} is not in the bytes at all')
        check(b'/Encrypt' not in redacted and opened.metadata in (None, {}),
              'and the metadata went with it')

        # A page stored sideways is where the geometry can quietly go wrong:
        # searching measures against the page as it is looked at, and the
        # rectangles are painted onto a canvas rendered the same way, so the
        # two have to agree. The rebuilt page must also come back the shape a
        # reader saw, not the shape the box stored.
        sideways_text = PdfWriter()
        sideways_text.append(io.BytesIO(FIXTURES.joinpath('plain.pdf').read_bytes()))
        # Not "page": that is the Playwright one, and shadowing it here breaks
        # every download from this point on.
        for sheet in sideways_text.pages:
            sheet.rotate(90)
        with open(FIXTURES / 'turned-text.pdf', 'wb') as handle:
            sideways_text.write(handle)
        shown = PdfReader(str(FIXTURES / 'turned-text.pdf')).pages[0]
        check(round(float(shown.mediabox.width)) == 300 and shown.rotation == 90,
              'the fixture is a 300x400 page turned a quarter, so it reads 400x300')

        # Set straight on the input rather than through the picker button: that
        # button opens the browser's own file dialog, which nothing here can
        # answer.
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'turned-text.pdf'))
        current.locator('img').first.wait_for(timeout=60000)
        current.get_by_role('textbox', name='Word or phrase to black out').fill('page')
        current.get_by_role('button', name='Black out every match').click()
        told = current.get_by_role('status')
        told.wait_for(timeout=60000)
        check('3 match' in told.inner_text(),
              f'the text is found on a turned page too ({told.inner_text()!r})')

        turned_out = PdfReader(io.BytesIO(produced_bytes(current, 'Redact')))
        box = turned_out.pages[0].mediabox
        check(round(float(box.width)) == 400 and round(float(box.height)) == 300,
              f'and it comes back the shape the reader saw '
              f'({round(float(box.width))}x{round(float(box.height))})')
        check(''.join(p.extract_text() for p in turned_out.pages).strip() == '',
              'with no text left on any page')

        print('== what a PDF says about itself ==')
        current = tool('Clean PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'talkative.pdf'))
        # Seeing the name sitting there is the argument for the tool. A button
        # labelled "remove metadata" is an abstraction over it.
        shown = current.get_by_text('a.person', exact=True)
        shown.wait_for(timeout=30000)
        check(shown.count() >= 1, 'the author is shown before anything is done to the file')
        check(current.get_by_text('Acme Holdings', exact=True).count() == 1,
              'and so is the custom key the software that wrote it added')
        cleaned = produced_bytes(current, 'Clean')
        text = cleaned.decode('latin-1')
        for secret in ('a.person', 'Acme Holdings', 'Q3 layoffs draft', 'xpacket'):
            check(secret not in text, f'{secret!r} is gone from the bytes')
        check(len(PdfReader(io.BytesIO(cleaned)).pages) == 1, 'and the page survived')

        # A file locked only by a permissions password opens in every reader
        # without a prompt, so the window has to work on it too rather than ask
        # for a secret that was never set.
        current.get_by_role('button', name='Clear', exact=True).click()
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'perms-only.pdf'))
        titled = current.get_by_text('Audit Source', exact=True)
        titled.wait_for(timeout=30000)
        check(titled.count() >= 1, 'a permissions-only file is read rather than refused')
        freed = PdfReader(io.BytesIO(produced_bytes(current, 'Clean')))
        check(not freed.is_encrypted, 'and comes back as a document any reader can open')
        check(freed.metadata is None or len(freed.metadata) == 0,
              'with what it said about itself taken out')

        print('== a file that only pretends to be encrypted ==')
        current = tool('Protect PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'half-sealed.pdf'))
        told = current.get_by_role('alert')
        told.wait_for(timeout=30000)
        check('does not encrypt everything' in told.inner_text(),
              'a half-sealed file is called out rather than shown as locked')
        check('half-sealed.pdf' in told.inner_text(),
              'and named, because in a pile of twenty it has to be findable')
        current.get_by_role('button', name='Clear', exact=True).click()

        print('== protect ==')
        current = tool('Protect PDF')
        current.locator('input[type=file]').set_input_files(str(FIXTURES / 'plain.pdf'))
        note = current.get_by_text('honoured by the reader')
        note.wait_for(timeout=15000)
        check(note.is_visible(), 'the restrictions note sits next to the controls it qualifies')

        # The note has to follow the settings. Nothing is restricted yet, so it
        # says the general thing; switching printing off has to sharpen it, and
        # adding an open password has to change which of the two limits applies.
        current.get_by_role('group', name='Printing').get_by_role(
            'radio', name='None', exact=True).click()
        check(current.get_by_text('no open password').is_visible(),
              'restricting with no open password is called out as opening for anyone')
        current.locator('input[type=password]').first.fill('browser-pw')
        check(current.get_by_text('can take these restrictions off').is_visible(),
              'once an open password is set, the note says the reader can still lift them')
        reader = produced(current, 'Lock PDF')
        check(reader.is_encrypted, 'the saved file is encrypted')
        # With no permissions password the open password is also the owner
        # password, so pypdf reporting OWNER here is the correct reading.
        check(reader.decrypt('browser-pw') != PasswordType.NOT_DECRYPTED,
              'the password typed in the browser opens it')
        check(len(reader.pages) == 3, f'the pages survived ({len(reader.pages)})')
        blank = PdfReader(io.BytesIO((FIXTURES / 'plain.pdf').read_bytes()))
        check(not blank.is_encrypted, 'the source on disk was not touched')

        print('== a tool that was used needs no connection ==')
        without_a_connection(browser)

        print('== a picture that goes over a canvas ==')
        by_way_of_a_canvas(browser)

        print('== what is offered was made of what is on the screen ==')
        the_document_on_the_screen(browser)
        the_settings_on_the_screen(browser)

        print('== a part of the page that does not arrive ==')
        lost_parts(browser)

        print('== the session as a whole ==')
        check(not offsite, f'nothing left the origin ({offsite[:3]})')
        check(not errors, f'no uncaught page error ({errors[:2]})')
        missing = [c for c in complaints
                   if 'wasmUrl' in c or 'cMapUrl' in c or 'standardFontDataUrl' in c or 'iccUrl' in c]
        check(not missing, f'pdf.js did not warn about an asset it could not find ({missing})')
        refused = [c for c in complaints if 'Content Security Policy' in c or 'Refused to' in c]
        check(not refused, f'no CSP violation ({refused})')
        browser.close()


if __name__ == '__main__':
    main()
