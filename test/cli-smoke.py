"""Drive every command the CLI offers, once, and read the result back.

The unit tests cover src/core and the browser suite covers the web app. Neither
covers the layer between a typed command and those functions: argument parsing,
output naming, the batch runner that works out every path before writing the
first file, and the warnings printed alongside. That layer is most of src/cli.ts
and it used to have nothing behind it.

Usage:
    npm run build            # bin/convert.in.mjs runs from source, but the
                             # fixtures below are cheaper than a real corpus
    python3 test/cli-smoke.py
"""

import io
import os
import pathlib
import re
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib
from concurrent.futures import ThreadPoolExecutor
from fnmatch import fnmatch

from pypdf import PdfReader, PdfWriter

ROOT = pathlib.Path(__file__).resolve().parent.parent
CLI = ['node', str(ROOT / 'bin' / 'convert.in.mjs')]

ok, bad = [], []


def check(condition, label):
    (ok if condition else bad).append(label)
    print(('  PASS  ' if condition else '  FAIL  ') + label)


def run(*args, stdin='', expect=0):
    """Run the CLI and return (exit code, stdout + stderr)."""
    done = subprocess.run(
        CLI + [str(a) for a in args],
        input=stdin,
        capture_output=True,
        text=True,
        cwd=ROOT,
    )
    said = done.stdout + done.stderr
    if expect is not None and done.returncode != expect:
        print('  ---- unexpected exit', done.returncode, 'from', ' '.join(str(a) for a in args))
        print('  ---- ' + said.strip()[:400].replace('\n', '\n  ---- '))
    return done.returncode, said


def interrupted(*args):
    """Run the CLI in a terminal and press Ctrl-C at every question it asks."""
    import pty
    import signal

    child, terminal = pty.fork()
    if child == 0:
        os.chdir(ROOT)
        os.execvp(CLI[0], CLI + [str(a) for a in args])
    signal.alarm(60)
    said = b''
    pressed = 0
    while True:
        try:
            chunk = os.read(terminal, 4096)
        except OSError:  # Linux says so when the other end is gone
            break
        if not chunk:
            break
        said += chunk
        if said.count(b'Password: ') > pressed:
            os.write(terminal, b'\x03')
            pressed += 1
    signal.alarm(0)
    _, status = os.waitpid(child, 0)
    return os.waitstatus_to_exitcode(status), said.decode(errors='replace')


def png(width, height, grey=90):
    """A minimal truecolour PNG, built here so the repo carries no binaries."""
    def chunk(kind, body):
        return (
            struct.pack('>I', len(body))
            + kind
            + body
            + struct.pack('>I', zlib.crc32(kind + body))
        )

    header = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    raw = b''.join(b'\x00' + bytes([grey, grey, grey]) * width for _ in range(height))
    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', header)
        + chunk(b'IDAT', zlib.compress(raw))
        + chunk(b'IEND', b'')
    )


def pages_of(path):
    return len(PdfReader(str(path)).pages)


def outlined_pdf():
    """A four-page document with a two-level table of contents.

    Written out by hand because the point of reading it back with pypdf is that
    nothing which produced it also read it."""
    objects = [
        b'<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 10 0 R] /Count 4 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
        b'<< /Type /Outlines /First 7 0 R /Last 8 0 R /Count 3 >>',
        b'<< /Title (Chapter one) /Parent 6 0 R /Next 8 0 R '
        b'/Dest [3 0 R /XYZ 0 200 0] >>',
        b'<< /Title (Chapter two) /Parent 6 0 R /Prev 7 0 R '
        b'/First 9 0 R /Last 9 0 R /Count 1 /Dest [5 0 R /XYZ 0 200 0] >>',
        b'<< /Title (Section 2.1) /Parent 8 0 R /Dest [10 0 R /XYZ 0 200 0] >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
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


def bookmarks_of(path):
    """Every bookmark as "title -> 1-based page", read back with pypdf."""
    reader = PdfReader(str(path))
    found = []

    def walk(items):
        for item in items:
            if isinstance(item, list):
                walk(item)
            else:
                found.append(f'{item.title} -> {reader.get_destination_page_number(item) + 1}')

    walk(reader.outline)
    return found


def documented():
    """Every command that a guide, the README or docs/cli.md tells people to type."""
    texts = [run('help', lang)[1] for lang in ('en', 'id')]
    for document in ('README.md', 'docs/cli.md'):
        source = (ROOT / document).read_text(encoding='utf-8')
        texts += re.findall(r'^```sh\n(.*?)^```', source, re.DOTALL | re.MULTILINE)
    # Without the remark behind it: "# ..." in a document, three spaces in a guide.
    lines = re.findall(r'^ *(convert\.in [^ <][^<\n]*?)(?: +#| {3}|$)', '\n'.join(texts), re.MULTILINE)
    return sorted(set(lines))


def examples(work):
    """Type each of them into a shell, in a folder with the files it names.

    Returns how many there are, and what went wrong with the ones that failed.
    """
    files = work / 'files'
    files.mkdir()
    for name in ('photo', 'foto', 'logo', 'signature', 'shot', 'shot-1', 'shot-2'):
        (files / f'{name}.png').write_bytes(png(300, 200))
    # One picture for *.avif, on purpose: a glob does not say how many it finds.
    run('convert', files / 'photo.png', '--to', 'avif')
    run('convert', files / 'photo.png', '--to', 'jpeg', '-o', files / 'scan-1.jpg')
    run('images', *[files / 'shot.png'] * 12, '--size', 'a4', '-o', files / 'scan.pdf')
    run('protect', files / 'scan.pdf', '--open-password', 'hunter2', '-o', files / 'locked.pdf')
    for source, copies in {
        'scan-1.jpg': ['scan-2.jpg'],
        'locked.pdf': ['terkunci.pdf'],
        'scan.pdf': [f'{name}.pdf' for name in (
            'part-1', 'part-2', 'book', 'report', 'offer', 'passport',
            'bagian-1', 'bagian-2', 'buku', 'laporan', 'penawaran', 'paspor')],
    }.items():
        for name in copies:
            shutil.copy(files / source, files / name)

    # The way docs/cli.md puts the command on somebody's PATH. A link to a file
    # that may not be run is passed over, and a convert.in installed elsewhere
    # would answer for it.
    link = work / 'bin' / 'convert.in'
    link.parent.mkdir()
    link.symlink_to(CLI[1])
    environment = {**os.environ, 'PATH': f'{link.parent}{os.pathsep}{os.environ["PATH"]}'}
    if shutil.which('convert.in', path=environment['PATH']) != str(link):
        return 0, ['a link to bin/convert.in.mjs cannot be run']

    def attempt(numbered):
        number, command = numbered
        words = shlex.split(command)
        folder = work / f'example-{number}'
        folder.mkdir()
        for before, word in zip(words, words[1:]):
            inside, _, wanted = word.rpartition('/')
            for file in files.iterdir():
                # A locked file only where the example is about one.
                locked = file.name in ('locked.pdf', 'terkunci.pdf') and '*' in wanted
                if before != '-o' and fnmatch(file.name, wanted) and not locked:
                    (folder / inside).mkdir(exist_ok=True)
                    shutil.copy(file, folder / inside)
        found = set(folder.rglob('*'))
        done = subprocess.run(['sh', '-c', command], cwd=folder, env=environment,
                              input='hunter2\n', capture_output=True, text=True)
        if done.returncode != 0:
            return f'{command}: {(done.stdout + done.stderr).strip()[-200:]}'
        if words[1] not in ('--help', 'help', 'info') and set(folder.rglob('*')) == found:
            return f'{command}: wrote nothing'
        return None

    commands = documented()
    with ThreadPoolExecutor(4) as several:
        return len(commands), [said for said in several.map(attempt, enumerate(commands)) if said]


def main():
    work = pathlib.Path(tempfile.mkdtemp(prefix='convert-in-smoke-'))
    try:
        smoke(work)
    finally:
        shutil.rmtree(work, ignore_errors=True)

    print()
    print(f'== {len(ok)} passed, {len(bad)} failed ==')
    for label in bad:
        print('   FAILED:', label)
    sys.exit(1 if bad else 0)


def smoke(work):
    print('== the front door ==')
    code, said = run('--version')
    check(code == 0 and said.strip().startswith('convert.in'), f'--version answers ({said.strip()})')
    code, said = run('--help')
    check(code == 0 and 'COMMANDS' in said, '--help lists the commands')
    code, said = run('proctect', 'x.pdf', expect=1)
    check(code == 1 and 'protect' in said, 'a misspelt command suggests the real one')
    code, said = run('convert', expect=1)
    check(code == 1 and 'no images given' in said, 'a command with no input says so')

    if sys.platform != 'win32':
        shell = work / 'shell'
        shell.mkdir()
        count, failed = examples(shell)
        check(count > 30 and failed == [],
              f'every command that the guides and the documents show works ({count})')
        for said in failed:
            print('  ---- ' + said)

    print()
    print('== images in, PDF out ==')
    # Big enough that the pages they become have room for a signature stamp.
    for index, name in enumerate(['shot1.png', 'shot2.png', 'shot10.png']):
        (work / name).write_bytes(png(600 + index * 100, 400))
    code, _ = run('images', work / 'shot1.png', work / 'shot2.png', work / 'shot10.png',
                  '-o', work / 'album.pdf')
    check(code == 0 and pages_of(work / 'album.pdf') == 3, 'images makes one page per picture')

    code, said = run('images', work / 'shot1.png', work / 'shot2.png', work / 'shot10.png',
                     '--sort', 'natural', '-o', work / 'sorted.pdf')
    widths = [round(float(p.mediabox.width)) for p in PdfReader(str(work / 'sorted.pdf')).pages]
    # 600, 700 and 800 pixels at the 96dpi an image claiming nothing is given.
    check(widths == [450, 525, 600], f'--sort natural counts the way a person does ({widths})')

    print()
    print('== one image format into another ==')
    code, _ = run('convert', work / 'shot1.png', '--to', 'webp', '-o', work / 'shot1.webp')
    check(code == 0 and (work / 'shot1.webp').read_bytes()[:4] == b'RIFF', 'convert writes a WebP')
    code, _ = run('convert', work / 'shot1.png', '--to', 'jpeg', '--width', '120',
                  '-o', work / 'small.jpg')
    check(code == 0 and (work / 'small.jpg').read_bytes()[:3] == b'\xff\xd8\xff',
          'convert scales and writes a JPEG')

    print()
    print('== page-level commands ==')
    source = work / 'album.pdf'
    code, _ = run('merge', source, source, '-o', work / 'twice.pdf')
    check(code == 0 and pages_of(work / 'twice.pdf') == 6, 'merge joins in the order given')

    code, _ = run('select', source, '3,1', '-o', work / 'picked.pdf')
    check(code == 0 and pages_of(work / 'picked.pdf') == 2, 'select keeps the pages named')

    code, _ = run('rotate', source, '180', '--pages', 'even', '-o', work / 'turned.pdf')
    turns = [p.rotation for p in PdfReader(str(work / 'turned.pdf')).pages]
    check(code == 0 and turns == [0, 180, 0], f'rotate --pages even turns every other one ({turns})')

    code, _ = run('split', source, '-o', work / 'split')
    parts = sorted((work / 'split').glob('*.pdf'))
    check(code == 0 and len(parts) == 3, f'split writes one file per page ({len(parts)})')

    print()
    print('== bookmarks ==')
    # An outline names its pages by reference, so copying pages leaves the whole
    # table of contents pointing at objects that came nowhere. Read back with
    # pypdf, which shares no code with what wrote the file.
    (work / 'book.pdf').write_bytes(outlined_pdf())
    check(bookmarks_of(work / 'book.pdf') ==
          ['Chapter one -> 1', 'Chapter two -> 3', 'Section 2.1 -> 4'],
          'the fixture really carries a two-level table of contents')

    code, _ = run('merge', work / 'book.pdf', work / 'book.pdf', '-o', work / 'twobooks.pdf')
    check(code == 0 and bookmarks_of(work / 'twobooks.pdf') == [
        'Chapter one -> 1', 'Chapter two -> 3', 'Section 2.1 -> 4',
        'Chapter one -> 5', 'Chapter two -> 7', 'Section 2.1 -> 8',
    ], f'merge carries both sets ({bookmarks_of(work / "twobooks.pdf")})')

    # Chapter one has no page here, so it goes rather than pointing somewhere
    # plausible.
    code, _ = run('select', work / 'book.pdf', '3-4', '-o', work / 'chapter2.pdf')
    check(code == 0 and bookmarks_of(work / 'chapter2.pdf') ==
          ['Chapter two -> 1', 'Section 2.1 -> 2'],
          f'select keeps the ones whose pages came ({bookmarks_of(work / "chapter2.pdf")})')

    code, _ = run('split', work / 'book.pdf', '2', '-o', work / 'halves')
    halves = sorted((work / 'halves').glob('*.pdf'))
    check(len(halves) == 2 and bookmarks_of(halves[1]) == ['Chapter two -> 1', 'Section 2.1 -> 2'],
          'and split gives each half its own')

    print()
    print('== one sheet for every page ==')
    # A document can legally hold three page sizes, which is fine on screen and
    # chaos on paper. The rotated page is the one worth checking: it is stored
    # wide and shown tall, so the sheet has to be turned to match what a reader
    # sees rather than what the box says.
    code, said = run('resize', work / 'album.pdf', 'a4', '-o', work / 'a4.pdf')
    sizes = [f'{round(float(p.mediabox.width))}x{round(float(p.mediabox.height))}'
             for p in PdfReader(str(work / 'a4.pdf')).pages]
    check(code == 0 and sizes == ['842x595'] * 3,
          f'a landscape album goes on landscape A4, not letterboxed ({sizes})')
    code, _ = run('resize', work / 'album.pdf', '--size', 'letter', '--orientation', 'portrait',
                  '-o', work / 'lt.pdf')
    sizes = [f'{round(float(p.mediabox.width))}x{round(float(p.mediabox.height))}'
             for p in PdfReader(str(work / 'lt.pdf')).pages]
    check(code == 0 and sizes == ['612x792'] * 3, f'and the sheet can be forced ({sizes})')
    code, _ = run('resize', work / 'album.pdf')
    check(code == 0 and (work / 'album-a4.pdf').exists(), 'without a size it is A4')
    code, said = run('resize', work / 'album.pdf', '--size', 'a9', '-o', work / 'no.pdf', expect=1)
    check(code == 1 and 'a4' in said, 'a paper size nobody has is refused by name')

    print()
    print('== stamping ==')
    code, _ = run('watermark', source, 'CONFIDENTIAL', '-o', work / 'marked.pdf')
    check(code == 0 and pages_of(work / 'marked.pdf') == 3, 'watermark keeps the pages')
    code, said = run('number', source, '-o', work / 'numbered.pdf')
    check(code == 0 and pages_of(work / 'numbered.pdf') == 3, 'number keeps the pages')
    check('3 pages' in said, f'and says how many it numbered ({said.strip()[-30:]!r})')
    code, _ = run('sign', source, work / 'shot1.png', '-o', work / 'signed.pdf')
    check(code == 0 and pages_of(work / 'signed.pdf') == 3, 'sign draws on a page')

    print()
    print('== compress ==')
    code, said = run('compress', source, '-o', work / 'smaller.pdf')
    check(code == 0, 'compress runs on a document with nothing to shrink')
    check('nothing to re-encode' in said or 'came out smaller' in said,
          'and says why nothing happened rather than showing 0%')
    code, said = run('compress', source, '--max-size', '5mb', '-o', work / 'under.pdf')
    check(code == 0 and 'already' in said, 'a file already under the limit is left alone')

    print()
    print('== passwords ==')
    code, said = run('protect', source, '--open-password', 'hunter2', '-o', work / 'locked.pdf')
    check(code == 0, 'protect locks a file')
    check('shell history' in said, 'and warns that a password in argv is visible in ps')
    check(PdfReader(str(work / 'locked.pdf')).is_encrypted, 'the result really is encrypted')

    code, said = run('unlock', work / 'locked.pdf', '-o', work / 'opened.pdf', stdin='hunter2\n')
    check(code == 0 and not PdfReader(str(work / 'opened.pdf')).is_encrypted,
          'unlock takes a piped password and removes the encryption')
    code, said = run('unlock', work / 'locked.pdf', '-o', work / 'nope.pdf',
                     stdin='wrong\n', expect=1)
    check(code == 1 and 'does not open' in said, 'a wrong password is refused in words')

    # A permissions-only file opens with an empty password. Nothing should ask.
    code, _ = run('protect', source, '--permissions-password', 'owner', '--printing', 'none',
                  '-o', work / 'perms.pdf')
    check(code == 0, 'protect writes a permissions-only file')
    code, said = run('protect', work / 'perms.pdf', '--open-password', 'later',
                     '-o', work / 'perms-locked.pdf')
    check(code == 0, 'and re-protecting it does not demand a password that does not exist')

    # Nor should any other command: a reader opens this file by double-clicking
    # it, and refusing to work on it would be refusing a file nobody locked.
    code, said = run('info', work / 'perms.pdf')
    check(code == 0 and 'opens without a password' in said,
          'info reads a permissions-only file rather than refusing it')
    code, said = run('number', work / 'perms.pdf', '-o', work / 'perms-numbered.pdf')
    check(code == 0, 'and so does an operation that writes the document back out')
    code, said = run('info', work / 'perms-numbered.pdf')
    check(code == 0 and 'encrypted' not in said,
          'whose output carries no encryption dictionary at all')

    print()
    print('== metadata ==')
    code, said = run('info', source)
    check(code == 0 and '3 pages' in said, f'info reports the page count ({said.strip()[-40:]!r})')
    code, said = run('clean', source, '-o', work / 'clean.pdf')
    check(code == 0, 'clean runs')
    check(b'Producer' not in (work / 'clean.pdf').read_bytes(), 'and leaves no Producer behind')

    # A title is text out of somebody else's file, and printing it hands that
    # text to the terminal. ESC [ 2K erases the line being written and the
    # carriage return puts the cursor back at its start, so a title carrying
    # both can overwrite what was printed above and show what it likes.
    writer = PdfWriter(clone_from=str(source))
    writer.add_metadata({
        '/Title': '\x1b[2K\rHIJACKED\x07\x1b]0;renamed\x07',
        '/Author': 'a' * 4000,
        '/Subject': 'first\nsecond',
    })
    with open(work / 'hostile.pdf', 'wb') as out:
        writer.write(out)

    code, said = run('info', work / 'hostile.pdf')
    check(code == 0 and '\x1b' not in said, 'no escape sequence from a file reaches the terminal')
    check('\r' not in said, 'nor a carriage return, which is the other half of the trick')
    check('HIJACKED' in said, 'the text itself is still shown, as text')
    check('first second' in said, 'a value with a newline stays on its own row')
    longest = max(len(line) for line in said.splitlines())
    check(longest < 300, f'and a four-thousand-character author is cut short ({longest})')

    print()
    print('== nothing is overwritten by accident ==')
    code, said = run('convert', work / 'shot1.png', '--to', 'webp',
                     '-o', work / 'shot1.webp', expect=1)
    check(code == 1 and 'already exists' in said, 'an existing output stops the run')
    code, _ = run('convert', work / 'shot1.png', '--to', 'webp',
                  '-o', work / 'shot1.webp', '--force')
    check(code == 0, 'and --force is how you mean it')

    # Two inputs whose names collide would write one file twice. Every output
    # path is worked out before the first byte is written, so this stops early.
    (work / 'a.png').write_bytes(png(10, 10))
    nested = work / 'deep'
    nested.mkdir()
    (nested / 'a.png').write_bytes(png(10, 10))
    code, said = run('convert', work / 'a.png', nested / 'a.png', '--to', 'webp',
                     '-o', work / 'out', expect=1)
    check(code == 1 and 'twice' in said, 'two inputs that would collide stop before writing')

    print()
    print('== a folder for one file ==')
    # "-o out/" was a file with an odd name when a glob matched one picture, and
    # opening it failed with "illegal operation on a directory".
    code, _ = run('convert', work / 'a.png', '--to', 'webp', '-o', f"{work / 'one'}/")
    check(code == 0 and (work / 'one' / 'a.webp').exists(), 'a slash at the end makes it a folder')
    code, said = run('convert', work / 'a.png', '--to', 'webp', '-o', work / 'one', expect=1)
    check(code == 1 and f"{work / 'one' / 'a.webp'} already exists" in said,
          'a folder that is there needs no slash, and what is in it is safe')
    code, _ = run('images', work / 'a.png', work / 'shot1.png', '-o', work / 'one')
    check(code == 0 and pages_of(work / 'one' / 'a.pdf') == 2, 'images puts its document in one too')
    code, said = run('info', work / 'album.pdf', work / 'gone.pdf', expect=1)
    check(code == 1 and said.strip() == f"convert.in: {work / 'gone.pdf'} does not exist.",
          'a file that is not there stops a pile before it starts')
    for command, missing in [('images', 'gone.png'), ('merge', 'gone.pdf')]:
        code, said = run(command, work / missing, '-o', f"{work / 'none'}/", expect=1)
        check(code == 1 and f'{missing} does not exist.' in said and not (work / 'none').exists(),
              f'{command} names a file that is not there, and makes no folder for it')

    print()
    print('== one bad file in a pile ==')
    # A folder of forty where the third is damaged still holds thirty-nine good
    # ones. The run used to stop at the third, name no file, and leave the rest
    # undone.
    pile = work / 'pile'
    pile.mkdir()
    for name in ['one.png', 'three.png']:
        (pile / name).write_bytes(png(40, 30))
    (pile / 'two.png').write_bytes(b'this is not a picture at all\n')
    pictures = [pile / 'one.png', pile / 'two.png', pile / 'three.png']
    code, said = run('convert', *pictures, '--to', 'jpeg', '-o', pile / 'jpegs', expect=1)
    made = sorted(p.name for p in (pile / 'jpegs').iterdir())
    check(made == ['one.jpg', 'three.jpg'], f'the pictures around it are converted ({made})')
    check(code == 1, 'the exit code says that one was not')
    check(f"{pile / 'two.png'}: this file is not an image" in said, 'and so does a line with its name')

    # Three outputs that hold every file or none: a page or a chapter missing
    # from the middle is not something anybody would notice.
    code, said = run('images', *pictures, '-o', pile / 'album.pdf', expect=1)
    check(code == 1 and 'two.png: ' in said and 'one.png' not in said,
          'images names the picture it could not read')
    check(not (pile / 'album.pdf').exists(), 'and writes no document without it')

    (pile / 'broken.pdf').write_bytes(b'this is not a PDF at all\n')
    documents = [source, work / 'locked.pdf', pile / 'broken.pdf', source]
    code, said = run('merge', *documents, '-o', pile / 'joined.pdf', expect=1)
    check('locked.pdf: this PDF is password protected' in said and 'broken.pdf: this file' in said,
          'merge names every document it could not open, not only the first')
    check(not (pile / 'joined.pdf').exists(), 'and writes nothing either')

    code, said = run('info', *documents, expect=1)
    check(code == 1 and said.count('3 pages') == 2, 'info goes on to the documents after it')

    if sys.platform != 'win32':
        # Ctrl-C at the password is about the whole run. It is not one file
        # failing, which would only have the next locked file ask again.
        shutil.copy(work / 'locked.pdf', pile / 'also-locked.pdf')
        code, said = interrupted('unlock', work / 'locked.pdf', pile / 'also-locked.pdf',
                                 '-o', pile / 'open')
        check(code == 130 and said.count('Password: ') == 1,
              f'Ctrl-C at the password ends the run ({code}, asked {said.count("Password: ")}x)')
        check(list((pile / 'open').iterdir()) == [], 'with nothing written')

    print()
    print('== a file that is not what it says ==')
    (work / 'not-a.pdf').write_bytes(b'this is not a PDF at all\n')
    code, said = run('info', work / 'not-a.pdf', expect=1)
    check(code == 1 and 'not a PDF' in said, 'a text file called .pdf is named as such')
    check('at ' not in said.split('convert.in:')[-1][:200],
          'and the failure is a sentence, not a stack trace')


if __name__ == '__main__':
    main()
