# convert.in

[![CI](https://github.com/kevinpradith/convert.in/actions/workflows/ci.yml/badge.svg)](https://github.com/kevinpradith/convert.in/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D20.19-brightgreen.svg)](package.json)
[![Release](https://img.shields.io/github/v/release/kevinpradith/convert.in?label=release)](https://github.com/kevinpradith/convert.in/releases/latest)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/kevinpradith/convert.in/badge)](https://scorecard.dev/viewer/?uri=github.com/kevinpradith/convert.in)

Image and PDF tools that never upload a file. The web app does its work in the
browser tab, the command line does the same work in your terminal, and both run
the same code.

**[Open convert.in](https://convertin.kevinpradith.my.id)**, or type
`npx convert-in --help`.

![The page: the headline "PDF and image tools that never upload a file" over a photograph of a sky, with the tool window below it.](docs/images/landing.webp)

![The window: ten tools down the left, three images loaded, and the settings for converting them along the bottom.](docs/images/tools.webp)

## Why

A scan of a passport, a signed contract, a medical form: converting one takes your
own computer a moment, so there is no reason to send it to somebody else's. Here
the file stays where it is. That leaves no upload to trust and nothing that could
leak later, and it is why there is no account, no queue and no daily limit.

## What it does

| In the window  | On the command line                            | What it does                                                                               |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Convert images | `convert`                                      | Turns PNG, JPEG, WebP, AVIF and JPEG XL into one another, and scales them if you like      |
| Compress PDF   | `compress`                                     | Shrinks the pictures inside, to a quality you set or until the file is under a limit       |
| Sign PDF       | `sign`                                         | Puts a picture of a signature on a page; in the window you can draw it                     |
| Images to PDF  | `images`                                       | Makes one PDF out of many images, one on each page                                         |
| Organize PDF   | `merge`, `select`, `rotate`, `split`, `resize` | Joins, reorders, turns, deletes and splits pages, or puts them all on one paper size       |
| Clean PDF      | `info`, `clean`                                | Shows what a PDF says about whoever made it, and takes that out                            |
| Redact PDF     | none                                           | Blacks out areas or every hit of a word, and removes what was there instead of covering it |
| Stamp PDF      | `watermark`, `number`                          | Adds a watermark or page numbers                                                           |
| Protect PDF    | `protect`, `unlock`                            | Locks a PDF with a password (AES-256), or takes off a password that you know               |
| PDF to images  | none                                           | Saves pages as PNG or JPEG at 72, 144 or 300 dpi                                           |

The window also opens GIF, BMP, ICO and SVG, and in Safari HEIC and TIFF. Every tool
but the last takes a pile of files at once. The interface speaks English and Bahasa
Indonesia.

## Run it

Both need [Node](https://nodejs.org) 20.19 or newer.

### In a terminal

Install it, or put `npx convert-in` where the examples say `convert.in`:

```sh
npm install -g convert-in
```

```sh
convert.in convert photo.png --to webp        # -> photo.webp, beside the original
convert.in compress passport.pdf --max-size 500kb
convert.in merge part-1.pdf part-2.pdf -o whole.pdf
convert.in select scan.pdf 1-3,7              # -> scan-selected.pdf
convert.in protect scan.pdf                   # asks for the password
```

It never overwrites a file unless you add `--force`. [docs/cli.md](docs/cli.md) has
the other commands and every flag, and `convert.in help` prints a guide of its own
(`convert.in help id` for Bahasa Indonesia).

### Your own copy of the web app

```sh
git clone https://github.com/kevinpradith/convert.in.git
cd convert.in
npm install
npm run dev      # http://localhost:5173
npm run build    # static files in dist/, for any web host
```

There is no server part and nothing to configure. [docs/hosting.md](docs/hosting.md)
has the response headers to send along.

## Privacy

Files, file names and passwords stay in the tab or in the terminal. The page asks
nobody but its own address for anything, and a test holds it to that: it runs the
tools in a real browser and fails if one request goes elsewhere. The only thing it
stores is the language you chose.

The page is also sent with a policy that makes the browser refuse most ways out. That
is a second lock and not a guarantee:
[docs/hosting.md](docs/hosting.md#what-the-policy-does-not-stop) says what gets past
it.

Each tool is fetched when you first use it. What you have used goes on working
without a connection until you close or reload the page.

## What it does not do

- **Read the text in a scan.** There is no OCR.
- **Open Office files.** Turning a `.docx` into a PDF takes LibreOffice on a server.
- **Shrink a PDF that is only text.** Compressing touches the pictures and nothing
  else, and says so when there are none.
- **Prove who signed.** A signature here is a picture on the page, not a certificate.
- **Carry form fields along** when pages are merged, selected or split. You are told
  before it happens.
- **Stamp in every script.** Watermarks and page numbers take the characters of
  Western European languages.

[docs/internals.md](docs/internals.md#limits) gives the reasons and a few smaller
limits.

## Help and contributing

Ask in the [discussions](https://github.com/kevinpradith/convert.in/discussions), and
report what does not work as an
[issue](https://github.com/kevinpradith/convert.in/issues/new/choose). For a security
problem see [SECURITY.md](SECURITY.md).

Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the checks they have
to pass, [docs/internals.md](docs/internals.md) says why things are built the way they
are, and the [code of conduct](CODE_OF_CONDUCT.md) applies to everyone. Until version
1.0 a flag can still change between minor versions, and
[CHANGELOG.md](CHANGELOG.md) says when one did.

convert.in is made and looked after by [Kevin Praditiansyah](https://kevinpradith.cv).

## Licence

[MIT](LICENSE). The code and the fonts it brings along keep their own licences, which
are in [THIRD-PARTY-NOTICES.txt](public/THIRD-PARTY-NOTICES.txt).
