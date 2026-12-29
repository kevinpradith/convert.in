# Command line

`convert.in` does in a terminal what the web app does in its window, with the same
code. Two tools exist in the window only, Redact PDF and PDF to images, because they
draw pages on a canvas, which a browser has and Node does not.

The tool carries a guide of its own: `convert.in help`, or `convert.in help id` for
Bahasa Indonesia.

## Install

It needs [Node](https://nodejs.org) 20.19 or newer. The package is called
[`convert-in`](https://www.npmjs.com/package/convert-in) and the command
`convert.in`:

```sh
npm install -g convert-in
convert.in --help
```

`npx convert-in --help` runs it without installing. Since 0.4.0 every version carries
a [provenance statement](https://docs.npmjs.com/generating-provenance-statements)
that names the commit it was built from.

From a clone, `npm link` puts the same command on your path and runs the TypeScript
as it is, so there is nothing to build. Where npm's own folder needs root, link the
launcher yourself:

```sh
ln -s "$PWD/bin/convert.in.mjs" ~/.local/bin/convert.in
```

## Commands

| Command                   | What it does                                      | Result, beside the input |
| ------------------------- | ------------------------------------------------- | ------------------------ |
| [`convert`](#convert)     | Turns one image format into another, or scales it | `photo.webp`             |
| [`compress`](#compress)   | Shrinks the pictures inside a PDF                 | `scan-compressed.pdf`    |
| [`sign`](#sign)           | Puts a picture of a signature on a page           | `offer-signed.pdf`       |
| [`images`](#images)       | Makes one PDF out of many images                  | `shot.pdf`               |
| [`merge`](#merge)         | Joins PDFs                                        | `part-merged.pdf`        |
| [`select`](#select)       | Keeps the pages you name, in that order           | `scan-selected.pdf`      |
| [`rotate`](#rotate)       | Turns pages                                       | `scan-rotated.pdf`       |
| [`split`](#split)         | Cuts one PDF into several                         | the folder `book-pages/` |
| [`resize`](#resize)       | Puts every page on one paper size                 | `report-a4.pdf`          |
| [`watermark`](#watermark) | Writes a text across the pages                    | `scan-watermarked.pdf`   |
| [`number`](#number)       | Prints page numbers                               | `report-numbered.pdf`    |
| [`protect`](#protect)     | Locks a PDF with a password                       | `scan-protected.pdf`     |
| [`unlock`](#unlock)       | Takes the password off                            | `locked-unlocked.pdf`    |
| [`info`](#info)           | Prints what a PDF is and what it says about you   | none                     |
| [`clean`](#clean)         | Takes out what a PDF says about you               | `offer-clean.pdf`        |

These flags work everywhere:

| Flag                 | Meaning                                                                       |
| -------------------- | ----------------------------------------------------------------------------- |
| `-o`, `--out <path>` | Where to write: a file, or a folder for several files and for `split`         |
| `-f`, `--force`      | Overwrite a file that exists, or let `split` write into a folder that is used |
| `-h`, `--help [id]`  | Print the guide                                                               |
| `-v`, `--version`    | Print the version                                                             |

## Files

**One file or many.** Every command but `split` takes as many files as you name.
`images` and `merge` make one document out of them, the others one result for each.

**Names.** Without `-o` a result lands beside its input under the name in the table
above, and one made from several files is named after what they share: `shot-1.png`
and `shot-2.png` become `shot.pdf`. An `-o` that ends in a slash, or that names a
folder, puts the results into that folder.

**Nothing is overwritten** without `--force`. All names are worked out before the
first file is written, so a run that would overwrite something, or give two results
one name, stops before it has done anything.

**A file that cannot be read costs only itself.** The others are written, the ones
that failed are named at the end, and the exit code is 1. `images` and `merge` write
one whole document or none.

**Order.** Pages follow the order the files arrive in, and most shells put
`shot10.png` before `shot2.png`. `--sort natural` counts the way you do. A warning
appears when the order looks like that.

**Pages.** `--pages` counts from 1 and takes `3`, `1-3,7`, `8-`, `odd` and `even`.
For `select`, a page named twice comes out twice.

**Windows paths** work as they are in PowerShell and cmd. Inside WSL they are
translated: `'C:\Users\me\shot.png'` is read from `/mnt/c/Users/me/shot.png`. Quote
them there, or the shell eats the backslashes.

## Images

### convert

```sh
convert.in convert photo.png --to webp
convert.in convert *.avif --to jpeg --quality 90 -o out/
convert.in convert logo.png --to webp --lossless
convert.in convert shot.png jpeg --width 800
```

It reads PNG, JPEG, WebP, AVIF and JPEG XL and writes the same five. The window opens
a few more, because a browser brings decoders of its own.

| Flag                 | Meaning                                                                     | Default               |
| -------------------- | --------------------------------------------------------------------------- | --------------------- |
| `--to <format>`      | `png`, `jpeg`, `webp`, `avif` or `jxl`; the last word can name it instead   | must be given         |
| `--quality <1-100>`  | How much detail to keep                                                     | see [below](#quality) |
| `--lossless`         | Change no pixel; for every format but JPEG, which has no such mode          | off                   |
| `--background <hex>` | What goes behind transparent parts in a JPEG                                | `#ffffff`             |
| `--width <px>`       | Scale to this width; the height follows                                     | as it is              |
| `--height <px>`      | Scale to this height; the width follows. With both, the picture fits inside | as it is              |
| `--stretch`          | Take `--width` and `--height` exactly, even if that changes the shape       | off                   |

What else happens on the way:

- **The metadata is dropped,** with it where a photo was taken and on which camera.
- **A colour profile is worked in.** The picture is put into sRGB, which is what a
  picture without a profile is taken for, so it looks the same without one. One kind
  of profile, made of tables instead of a formula, is dropped without that.
- **A photo stored on its side is turned upright.** JPEG notes in a tag how the camera
  was held. The turn is made in the pixels instead, so it holds in every program.
- **Transparent parts of a JPEG are filled** with `--background`. The other formats
  keep them.
- **Only the first frame** of an animation is kept.

#### Quality

The scales of the formats do not mean the same, so the defaults differ. They are
chosen to look alike.

| Format  | Default  | Why                                                                              |
| ------- | -------- | -------------------------------------------------------------------------------- |
| JPEG    | 80       | the usual setting on the web, and the reference for the others                   |
| WebP    | 82       | as close to the original as JPEG 80, [measured by Malte Ubl][quality] with DSSIM |
| AVIF    | 64       | the same                                                                         |
| JPEG XL | 75       | the default of libjxl                                                            |
| PNG     | lossless | made smaller with Oxipng, which changes no pixel                                 |

[quality]: https://www.industrialempathy.com/posts/avif-webp-quality-settings/

#### Window and terminal

Both run the same encoders: MozJPEG, libwebp, libavif, libjxl and Oxipng, compiled to
WebAssembly and packaged by [jSquash](https://github.com/jamsinclair/jSquash), which
took them from [Squoosh](https://github.com/GoogleChromeLabs/squoosh). In Chrome, a
PNG, JPEG or WebP turned into one of those three comes out byte for byte the same in
both. With AVIF and JPEG XL the bytes differ and the picture looks the same: the
browser reads them with a decoder of its own, and the page writes them on several
threads.

### images

```sh
convert.in images shot-*.png
convert.in images scan-*.jpg -o scan.pdf --size a4 --margin 24
```

A JPEG or a PNG goes into the PDF as it is. Other formats are written as PNG first,
which loses nothing.

| Flag                      | Meaning                                                          | Default                   |
| ------------------------- | ---------------------------------------------------------------- | ------------------------- |
| `--size <mode>`           | `fit` cuts the page to the picture; or `a4`, `letter`            | `fit`                     |
| `--orientation <way>`     | `auto`, `portrait` or `landscape`                                | `auto`                    |
| `--dpi <n>`               | How many pixels make an inch when the page is cut to the picture | what the file says, or 96 |
| `--margin <pt>`           | White border, in points (72 to the inch)                         | 0                         |
| `--sort <given\|natural>` | The order of the files, see [Files](#files)                      | `given`                   |

## PDF

### compress

```sh
convert.in compress scan.pdf
convert.in compress scan.pdf --quality 40 --max-side 1200
convert.in compress passport.pdf --max-size 500kb
```

Writes the JPEG pictures inside again, smaller. That is nearly all the weight of a
scan. A picture stays as it was when the new one would not be smaller, and text, drawings
and other kinds of pictures are never touched, so a PDF that is only text keeps its
size. The tool says so.

| Flag                | Meaning                                                        | Default |
| ------------------- | -------------------------------------------------------------- | ------- |
| `--quality <1-100>` | Quality of the pictures                                        | 55      |
| `--max-side <px>`   | Shrink pictures whose longer side has more pixels than this    | off     |
| `--max-size <size>` | Try harder and harder until the file is under `500kb` or `2mb` | off     |

With `--max-size` every try starts from the original. A file that is small enough
already is copied, and when no try gets there, the smallest one is written and the
tool says what is missing. A kilobyte is 1,000 bytes here, so a form that means 1,024
accepts the file too.

### sign

```sh
convert.in sign offer.pdf signature.png
convert.in sign offer.pdf signature.png --pages 1,4 --position top-right --width 200
```

Draws the picture onto the page, the way signing a printout and scanning it does. It
proves nothing about who signed or whether the file was changed later. A PNG with a
transparent background lets the paper show through.

| Flag                 | Meaning                                                | Default        |
| -------------------- | ------------------------------------------------------ | -------------- |
| `--signature <file>` | The picture; the last word can name it instead         | must be given  |
| `--pages <ranges>`   | Which pages                                            | the last       |
| `--position <place>` | `top` or `bottom`, then `-left`, `-center` or `-right` | `bottom-right` |
| `--width <pt>`       | Width on the page, in points                           | 150            |
| `--margin <pt>`      | Distance from the edges, in points                     | 36             |

### merge

```sh
convert.in merge part-1.pdf part-2.pdf -o whole.pdf
```

`--sort natural` orders the files the way a person counts, see [Files](#files).
Bookmarks come along. Form fields do not, here and with `select` and `split`, and you
are told before it happens.

### select

```sh
convert.in select scan.pdf 1-3,7
convert.in select scan.pdf --pages 5,1-3
```

Keeps the pages you name, in the order you name them, so it also reorders, deletes
and repeats pages. Bookmarks follow their pages. Name the pages with `--pages` to
give it several files.

### rotate

```sh
convert.in rotate scan.pdf
convert.in rotate scan.pdf 180 --pages even
```

Turns pages clockwise. The angle is a multiple of 90, as the last word or with
`--by`; without one it is 90. `--pages` says which pages, otherwise it is all of them.

### split

```sh
convert.in split book.pdf 10
```

Writes a folder of PDFs with this many pages in each, 1 when you name no number.
`--every 10` says the same.

### resize

```sh
convert.in resize report.pdf
convert.in resize scan.pdf letter --margin 18
```

Scales each page to fit one paper size and centres it, so nothing is stretched and
nothing is cut off. Comments and form fields are scaled along.

| Flag                  | Meaning                                                                  | Default |
| --------------------- | ------------------------------------------------------------------------ | ------- |
| `--size <paper>`      | `a4`, `letter`, `legal`, `a3` or `a5`; the last word can name it instead | `a4`    |
| `--orientation <way>` | `auto` turns the paper to match each page; or `portrait`, `landscape`    | `auto`  |
| `--margin <pt>`       | White border, in points                                                  | 0       |

### watermark

```sh
convert.in watermark scan.pdf "CONFIDENTIAL" --opacity 0.2
```

| Flag                | Meaning                                    | Default       |
| ------------------- | ------------------------------------------ | ------------- |
| `--text <words>`    | The text; the last word can say it instead | must be given |
| `--pages <ranges>`  | Which pages                                | all           |
| `--opacity <0-1>`   | How strong it is                           | 0.12          |
| `--angle <degrees>` | How far it leans                           | 45            |
| `--text-size <pt>`  | Size of the letters                        | fits the page |

### number

```sh
convert.in number report.pdf --format "{n} / {total}" --position bottom-right
```

| Flag                 | Meaning                                                | Default         |
| -------------------- | ------------------------------------------------------ | --------------- |
| `--format <text>`    | What to print; `{n}` is the page, `{total}` the count  | `{n}`           |
| `--start <n>`        | The first number                                       | 1               |
| `--pages <ranges>`   | Which pages                                            | all             |
| `--position <place>` | `top` or `bottom`, then `-left`, `-center` or `-right` | `bottom-center` |
| `--text-size <pt>`   | Size of the digits                                     | 10              |
| `--margin <pt>`      | Distance from the edge, in points                      | 28              |

A watermark and a page number are written in Helvetica, one of the fonts a PDF reader
brings along. It covers the characters of Western European languages; other text is
refused with a message.

### info

```sh
convert.in info offer.pdf
```

Prints the number of pages, the size of the file and of the first page, whether it is
locked and what the lock leaves readable, and everything the file says about whoever
made it: author, software, dates and what a program added of its own.

### clean

```sh
convert.in clean offer.pdf
convert.in clean *.pdf -o sent/
```

Takes all of that out, the hidden XMP copy of it included. The pages stay as they are.

## Passwords

### protect

```sh
convert.in protect scan.pdf
convert.in protect scan.pdf --printing low --no-copying
```

Locks with AES-256, which Acrobat calls "Acrobat X and later". Without
`--open-password` it asks for the password on the screen, and that is the better way:
one typed as an argument stays in the history of your shell and shows up in the list of
running programs.

| Flag                          | Meaning                                                        | Default   |
| ----------------------------- | -------------------------------------------------------------- | --------- |
| `--open-password <pw>`        | Needed to read the file                                        | asked for |
| `--permissions-password <pw>` | Needed to lift the limits below; must not be the open password | none      |
| `--password <pw>`             | The password the file has already, if it is locked             | none      |
| `--printing <level>`          | `none`, `low` or `high`                                        | `high`    |
| `--changes <level>`           | `none`, `assembly`, `forms`, `comments` or `any`               | `any`     |
| `--no-copying`                | Do not allow text and pictures to be copied                    | allowed   |

`--changes assembly` allows adding, removing and turning pages, `forms` filling in
forms, `comments` forms and comments, and `any` everything. Screen readers are always
let in.

### unlock

```sh
convert.in unlock locked.pdf
```

Opens files with the older kinds of encryption too: RC4 with 40 and 128 bits, AES with
128 and 256. To give an old file the current one, unlock it and protect it again. On
Linux and macOS the unlocked copy can be read by your own account only.

`--password <pw>` names the password. In a script, hand it over without writing it into
the command:

```sh
printf '%s' "$PASSWORD" | convert.in unlock locked.pdf
```

### What a password does not do

These limits come from the format and hold for files made with Acrobat too.

- **Limits on printing, changing and copying are a request.** A reader is asked to
  honour them. Whoever has the open password can take them off, and a file that has
  only a permissions password opens for everybody, in every command here as well: what
  comes out carries no limits any more. Only an open password keeps a document shut.
- **Encryption does not prove that a file is unchanged.** It is AES in CBC mode without
  a check on the content. Researchers have used gaps like this one to get at the
  contents of locked files in
  [all 27 readers they tried](https://www.pdf-insecurity.org/encryption/encryption.html).
  A digital signature would prove it, and `sign` does not make one.
- **A short password is a weak one.** Somebody with the file can try as many as they
  like. Only the first 127 bytes count, so a longer password is refused.

A PDF may also be locked in part and leave its pages readable. `info` names what is
open in such a file. Files written here are always locked as a whole.

---

[Back to the README](../README.md)
