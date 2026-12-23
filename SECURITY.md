# Security policy

## Reporting a vulnerability

Please do not open a public issue for it. Use
[GitHub's private reporting](https://github.com/kevinpradith/convert.in/security/advisories/new)
on this repository. It opens a thread that only you and the maintainer can read, and that
can become a published advisory once a fix is out.

You get an answer within seven days. If none comes, the report may not have arrived: open
a public issue that says only that you are waiting for one, and leave the details out.

## Supported versions

The latest release, and no older one. Below version 1.0 there is no branch for older
versions: a fix lands on `main` and goes out with the next release.

## What counts as one

The project makes two promises. No file leaves the machine it is opened on, and a document
that was locked with a password is really locked. Whatever breaks one of them counts:

- **A leak.** Any way by which the content of a file, its name or a password reaches the
  network.
- **A hole in the policy.** Something that a page can send out in the background although
  the Content-Security-Policy in `vercel.json` and `public/_headers` should refuse it. Two
  gaps that no policy closes today are
  [known already](docs/hosting.md#what-the-policy-does-not-stop).
- **A weak lock.** A mistake in `src/core/pdf-security.ts`: in how the key is made, in the
  choice of the cipher, or something left readable in a file that was just locked.
- **A redaction that can be undone.** What Redact PDF covered is gone from the file and not
  hidden in it, and the metadata went with it.
- **A file that runs code.** An SVG above all, which is drawn through an `<img>` because a
  browser runs no script in there.
- **A file that reaches past itself.** A PDF or a picture that makes a tool read or write
  something that is not its own.
- **A file name that does more than name a file.** `safeName` in `src/ui/files.ts` has to
  clean every name a download is saved under.

## What does not

- **Restrictions on a PDF that somebody lifts who can open it.** The format works that way,
  and both the window and the command line say so before they write such a file.
- **A file that keeps your own tab or terminal busy.** It stops nobody else's work.
- **Anything that needs an attacker who runs programs as you already.**
- **The output of a scanner** without a word on how it applies to a page that has no server.

## How this is tested

The browser suite serves the finished build with its real headers and fails when one
request leaves the origin. Files that were locked here are read back by pypdf, which shares
no code with what wrote them. Damaged files are thrown at the command line, and made-up
values at the functions that read them. [CONTRIBUTING.md](CONTRIBUTING.md#tests) says how to
run all of it, and GitHub runs it for every pull request.

What these checks are made of is pinned as well: every GitHub Action to one commit, because
a tag can be moved to other code, and every package to the hash of its files.
