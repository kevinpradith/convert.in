# Contributing

Issues and pull requests are welcome. For a question or an idea that is not a report yet,
start a [discussion](https://github.com/kevinpradith/convert.in/discussions). For a security
problem see [SECURITY.md](SECURITY.md).

Two things are left out on purpose and are unlikely to be accepted: anything that uploads a
file, and anything that needs a server. Both would break the one promise this project makes.
For something large, ask first, so that nobody writes it for nothing.

## Set it up

You need [Node](https://nodejs.org) 20.19 or newer. There is nothing to configure.

```sh
git clone https://github.com/kevinpradith/convert.in.git
cd convert.in
npm install
npm run dev                 # the web app, on http://localhost:5173
npm run cli -- --help       # the command line, from the source
```

| Where        | What is in it                                                                      |
| ------------ | ---------------------------------------------------------------------------------- |
| `src/core/`  | The work itself, shared by both sides. Bytes in, bytes out, no interface           |
| `src/cli.ts` | The command line on top of it, and `src/help.ts`, its guide in both languages      |
| `src/ui/`    | The window: a component for each tool, what they share, and every text (`i18n.ts`) |
| `scripts/`   | What a build does beside bundling: licence notices, the first screen, the CLI      |
| `test/`      | The tests, described [below](#tests)                                               |
| `public/`    | Files that are served as they are, `_headers` among them                           |
| `docs/`      | The command line, hosting, and [why things are built this way](docs/internals.md)  |

## Before you open a pull request

```sh
npm run typecheck
npm run format:check        # npm run format puts it right
npm test
npm run build
```

- **A new tool, command or flag comes with a test, and so does a fix:** one that fails
  without the change.
- **Code and documents change together.** A new flag belongs in both guides in `src/help.ts`
  and in [docs/cli.md](docs/cli.md). The tests look for it there, and they run every command
  that a document shows.
- **A text in the interface needs both languages,** see
  [the two languages](#the-two-languages).
- **Something people will notice gets a line in [CHANGELOG.md](CHANGELOG.md),** under
  Unreleased.

By opening a pull request you agree that your contribution is licensed under the
[MIT License](LICENSE) like the rest. There is nothing else to sign.

## How a change reaches main

`main` takes nothing but pull requests, the maintainer's included. The checks have to pass
on top of the current `main`, so a branch that has fallen behind is updated first, and a
change by somebody else needs an approval. A pull request is merged as one commit, so it
should hold one change. A tag that names a release cannot be moved or deleted.

### Signed commits

GitHub refuses to merge a pull request with an unsigned commit in it. An SSH key is enough.
These settings stay in your copy of this repository:

```sh
ssh-keygen -t ed25519 -C "you@example.com (signing)" -f ~/.ssh/id_ed25519_signing
git config gpg.format ssh
git config user.signingkey ~/.ssh/id_ed25519_signing.pub
git config commit.gpgsign true
```

Then add the public key to your GitHub account, with **Signing Key** as its type. A key added
for authentication does not count.

## Tests

`npm test` needs nothing else and takes a few seconds. `test/core.test.ts` and the files
beside it name the cases somebody thought of. `test/properties.test.ts` says what must hold
for any input and lets fast-check make the inputs up: that no page range names a page the
document does not have, for example. A function that reads text or bytes from outside
belongs in there as well. A failure prints the seed that repeats it.

The other suites are written in Python, so that the results are checked by something other
than the library that made them:

```sh
pip install --require-hashes -r test/requirements.txt
python3 -m playwright install chromium
```

| Run it when you touch               | Command                                     | What it does                                                                     |
| ----------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------- |
| `src/core/` or the command line     | `npm run test:cli`                          | Runs every command, and every example in the documents, and reads the results    |
| The window, the headers, pdf.js     | `npm run test:browser`                      | Drives the built app in Chromium, under the headers of `public/_headers`         |
| Encryption                          | `python3 test/encryption-audit.py fixtures` | Opens locked files with pypdf, which shares no code with what wrote them         |
| Anything that reads somebody's file | `npm run test:fuzz -- ./fixtures`           | Damages files and asks how they are refused: a sentence passes, a crash does not |

The last three read sample files, and the browser suite reads the finished build. Make both
first:

```sh
npm run audit:fixtures -- ./fixtures
npm run build
```

`npm run test:fuzz -- ./fixtures --rounds 400 --seed 12` tries more, or repeats a run that
failed. GitHub runs all of this for every pull request.

## The two languages

The window and the guide come in English and Bahasa Indonesia, from `src/ui/i18n.ts` and
`src/help.ts`. The type check fails when a text of the window is missing in one of them, and
a test compares the commands, the flags and the examples of the two guides.

The Indonesian is formal: `you` is **Anda**, spelling follows
[EYD Edisi V](https://ejaan.kemendikdasmen.go.id/eyd/), and where KBBI marks a word _cak_
(colloquial), the standard one is used: `hanya`, `tetapi` and `jika`, not `cuma`, `tapi` and
`kalau`. A technical term that people search for in English stays English, such as `password`
and `flag`.

`src/help.ts` is laid out in columns by hand, so Prettier leaves it alone.

## Dependencies

Anything that ends up in the web app also ends up in the licence notices. `npm run build`
writes them anew to `public/THIRD-PARTY-NOTICES.txt`; commit the result. The packages are
read out of the bundle, so there is no list to keep, and one that brings no licence file
stops the build. Three things need a hand:

- **A copyleft licence** needs a discussion first, since it could change the terms of the
  whole project.
- **A font** is served and not bundled, so add it to `scripts/notices.mjs` yourself, with its
  licence in `public/fonts/`. Under the SIL Open Font License, a font that was cut down may
  not keep a reserved name, which is why the headline's is called "Convert Display".
- **`@types/node` stays at the oldest Node supported here.** With newer types, a function
  that Node 20 does not have would pass the type check. To use one, raise `engines` in
  `package.json` along with it.

## Releasing

For the maintainer. A tag starts `.github/workflows/release.yml`, which stops unless the tag,
`package.json` and `CITATION.cff` name the same version and the commit is on `main`.

1. Give the version its own heading and date in `CHANGELOG.md`, set it in `package.json`,
   `package-lock.json` and `CITATION.cff`, and merge that.
2. Rehearse with `gh workflow run release.yml`. It builds and packs, and asks npm whether it
   would take the file, without sending it.
3. `git tag -s v0.5.0 -m 'convert.in 0.5.0' && git push origin v0.5.0`
4. Approve the version under Staged Packages on npmjs.com, or with `npm stage approve`. Until
   then nobody can install it.

The workflow builds the package once, attaches it to a GitHub release with this version's
part of the changelog, and stages the same file on npm. A published release cannot be
changed; a mistake is mended by the next version. There is no npm token to keep: npm trusts
the workflow by its file name, so renaming the file stops publishing until the setting on
npmjs.com follows.

The package holds one bundled file, made by `scripts/build-cli.mjs`, and not the source.
`npm pack` leaves it in `dist-cli/`, and as long as it is there, `bin/convert.in.mjs` runs it
and not `src/`.
