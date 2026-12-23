"""Files written out by hand, for the suites.

The point of reading one back with pypdf, with pdf.js or with a browser is that
nothing which produced it also read it. It also keeps binaries out of the
repository, and an image library out of what the suites need."""

import struct
import zlib


def pdf_file(objects, more=b''):
    """These objects, numbered from 1, in a file. The first is the catalogue,
    and `more` is what else the trailer says."""
    out = bytearray(b'%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += b'%d 0 obj\n' % number + body + b'\nendobj\n'
    start = len(out)
    out += b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1)
    for offset in offsets:
        out += b'%010d 00000 n \n' % offset
    out += b'trailer\n<< /Size %d /Root 1 0 R %s>>\nstartxref\n%d\n%%%%EOF\n' % (
        len(objects) + 1,
        more,
        start,
    )
    return bytes(out)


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


def grey_png(width, height, grey=90):
    """One flat grey, in true colour."""
    return png_file(width, height, 2, (b'\x00' + bytes([grey]) * 3 * width) * height)
