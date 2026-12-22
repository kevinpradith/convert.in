# Contributing

Issues and pull requests are welcome.

## Licensing of contributions

By opening a pull request you agree that your contribution is licensed under the
[MIT License](LICENSE), the same terms as the rest of the project. There is no
separate agreement to sign. This is worth stating rather than assuming: without
it, a contribution stays under its author's exclusive copyright and the project
has no clear right to ship it.

## Before you open a pull request

```sh
npm install
npm run typecheck
npm run format:check
npm test
npm run build
```

Formatting is Prettier's, pinned to an exact version and configured in
`.prettierrc.json`: 100 columns, single quotes, no semicolons. `npm run format`
writes it. CI runs `format:check` rather than `format`, so a pull request is
told what to run instead of having its diff rewritten underneath it.
`src/help.ts` is excluded, because the guide is laid out in columns by hand and
a formatter cannot see them.

## How a change reaches main

`main` takes nothing but pull requests, the maintainer's included. The checks
have to pass on top of the current `main`, so a branch that has fallen behind is
updated first, and a change by somebody else needs an approval. A pull request
is merged as one commit, so it should hold one change. A tag that names a
release cannot be moved or deleted.

A new tool, command or flag comes with a test, and so does a fix: one that fails
without the change.

## Signed commits

Every commit in a pull request has to be signed, or GitHub refuses to merge it.
The one commit that reaches `main` is signed by GitHub. Use an SSH key rather
than GPG: Git has supported it since 2.34, GitHub verifies an `ssh-ed25519` key
the same way, and there is no keyring to keep alive. The settings live in this
repository rather than in a global config, so cloning it does not change how
you commit anywhere else:

```sh
ssh-keygen -t ed25519 -C "you@example.com (convert.in signing)" -f ~/.ssh/id_ed25519_signing
git config gpg.format ssh
git config user.signingkey ~/.ssh/id_ed25519_signing.pub
git config commit.gpgsign true
git config tag.gpgsign true
```

Add the public key to your account as a **signing key** — the list is separate
from authentication keys, and a key in the wrong list verifies nothing. Then
point Git at a file of the keys it should trust, so `git log --show-signature`
can check them without asking GitHub:

```sh
printf '%s namespaces="git" %s\n' you@example.com "$(cut -d' ' -f1,2 ~/.ssh/id_ed25519_signing.pub)" \
  >> ~/.ssh/allowed_signers
git config gpg.ssh.allowedSignersFile ~/.ssh/allowed_signers
```

A signature says the commit came from the key it names. It does not say the
change is correct, and it is not a substitute for reading one.

## The two languages

The interface and the guide ship in English and Bahasa Indonesia, in
`src/ui/i18n.ts` and `src/help.ts`. The Indonesian is written in the formal
register, following the same rules Mozilla's Indonesian localisation team works
to: `you` is **Anda**, singular and plural; conversational forms, slang and
regional expressions are not used; and spelling follows
[EYD Edisi V](https://ejaan.kemendikdasmen.go.id/eyd/), the Badan Bahasa
standard. Where KBBI marks a word _cak_ — the colloquial register — the standard
form is the one that belongs here: `hanya` rather than `cuma`, `tetapi` rather
than `tapi`, `jika` rather than `kalau`.

A technical term keeps its English form where that is what a person would search
for. `password`, `flag` and `path` are left alone on purpose; translating them
would make the guide harder to use, not easier.

`id` must have the same shape as `en` or the build fails, so a new string has to
be added to both at once.

## Two choices about the toolchain

`@types/node` is held at the **oldest** Node this project supports rather than
the newest one you are likely to be running. `package.json` says
`"engines": { "node": ">=20.19" }`, and typing against a newer release would let
an API that does not exist on 20 pass the typechecker and fail for whoever is
actually on it. Dependabot is told not to offer the major, because taking it
would lift the floor without anybody deciding to. If you need something newer,
raise the engines floor deliberately and move both together.

`typescript` is on 7, the native compiler. It typechecks this project in about
1.8 seconds against about 10.3 for 5.9, measured on this repository, and it
ships as platform binaries picked by `npm install`, so a fresh clone gets the
one for its own machine.

If you touch anything under `src/core/`, the browser is not the only consumer:
the CLI imports the same modules. `npm run test:cli` drives every command once
and reads the result back, which covers the argument parsing and output naming
that `npm test` does not reach:

```sh
npm run test:cli
```

`npm test` runs two kinds of test. `test/core.test.ts` says what a function
answers for the cases somebody thought of. `test/properties.test.ts` says what
must hold whatever it is given, and lets fast-check make up the inputs: a page
range never names a page the document does not have, a saved file name is never
a path. A new function that reads text or bytes from outside belongs in the
second one too. A failure prints the seed and path that repeat it.

If you touch encryption, run the independent audit as well. It reads the files
back with `pypdf`, so a mistake that both sides of `pdf-lib` agree on still gets
caught:

```sh
npm run audit:fixtures -- ./fixtures
python3 test/encryption-audit.py ./fixtures
```

If you touch anything that reads a file it did not write, run the fuzz suite.
It damages the fixtures on purpose and asks how the result is refused: a
sentence about the file and exit 1 pass, a stack trace, an unexpected exit code
or a run that never finishes do not. The mutations are seeded, so a failure
reproduces exactly from the seed printed in its header:

```sh
npm run test:fuzz -- ./fixtures
npm run test:fuzz -- ./fixtures --rounds 400 --seed 12
```

If you touch the interface, the response headers or anything pdf.js loads, run
the browser suite. It serves the real `dist/` with the real `public/_headers`,
so a change that only works without the Content-Security-Policy fails here
rather than after deployment:

```sh
npm run build
npm run test:browser
```

All four Python suites install from one pinned file:

```sh
pip install --require-hashes -r test/requirements.txt
python3 -m playwright install chromium
```

The two packages that are wanted, `playwright` and `pypdf`, stand in
`test/requirements.in`. The file you install is made from it and names what they
bring along as well, each with the hash of every file it was released as, so pip
refuses anything else. The encryption audit needs pypdf's crypto extra, since
every fixture it reads back is AES-256 and pypdf leaves that dependency optional.

## Adding a dependency

Anything that ends up in the browser bundle also ends up in the licence notices.
Run `npm run notices` and commit the result: the script builds the bundle, reads
the packages back out of the sourcemaps and reproduces the licence of every one
it finds, so there is no list to keep in step by hand.

```sh
npm run notices
```

`npm run build` runs it first, and CI fails if the committed
`public/THIRD-PARTY-NOTICES.txt` does not match what the bundle now needs. A
package that ships no licence file stops the script rather than being skipped
quietly. If a dependency ships loose files rather than bundled code, copy the
directory whole so its licence file travels with it, the way the pdf.js assets
are handled in `vite.config.ts`. A dependency under a copyleft licence needs
discussing first, since it would change the terms the whole project can ship
under.

A font is the one thing the sourcemap sweep cannot see, because the files in
`public/fonts/` are served rather than imported. Add its notice by hand in
`scripts/notices.mjs`, put its licence beside it in `public/fonts/`, and check
whether the family reserves its name: under the SIL Open Font License a subset
is a modified version, and clause 3 forbids a modified version from keeping a
reserved font name.

## Releasing

The tarball npm receives is not this tree. `prepack` runs `scripts/build-cli.mjs`,
which bundles `src/cli.ts` into `dist-cli/cli.mjs` with everything in
`dependencies` left external, so an installed copy runs JavaScript and never
sees tsx or esbuild. `npm pack --dry-run` shows exactly what would go: five
files, the sources not among them.

Pushing a tag starts `.github/workflows/release.yml`. Three things have to agree
or it stops: the tag, `package.json` and `CITATION.cff`. So does the commit, which
has to be on `main`.

1. Give the version its own heading and date in `CHANGELOG.md`, and set it in
   `package.json`, `package-lock.json` and `CITATION.cff`. Merge that.
2. Rehearse with `gh workflow run release.yml`. It builds and packs, and asks npm
   whether it would take the file, without sending it.
3. `git tag -s v0.5.0 -m 'convert.in 0.5.0' && git push origin v0.5.0`

One job builds the tarball once. Another attaches it to a GitHub release, with
this version's part of the changelog as the notes; a published release is
immutable, so a mistake in it is mended by the next version. The third stages the
same file on npm, where nobody can install it yet. The last step is a person's:
approve it under Staged Packages on npmjs.com, or with `npm stage approve`, which
both ask for a second factor.

There is no npm token in this repository: the workflow mints a short-lived OIDC
one and npm attaches a provenance attestation naming the commit it was built from.
That trust relationship is configured in the package's settings on npmjs.com and
names the workflow by its filename, so renaming that file stops publishing until
the setting follows.

## Scope

Two things are deliberately absent and are unlikely to be accepted: anything
that uploads a file, and anything that requires a server. The privacy claim is
tested, not promised, and both would break it.
