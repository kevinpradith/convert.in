# Hosting it

The build is a folder of static files. There is no server part, no environment
variable and nothing to configure:

```sh
npm run build      # -> dist/
```

Put `dist/` on Vercel, Netlify, Cloudflare Pages, GitHub Pages or any other web host. It
works from a subfolder too, such as a GitHub Pages project site. It has to be served,
though: opened from the disk, a browser refuses to load its scripts.

[convertin.kevinpradith.my.id](https://convertin.kevinpradith.my.id) is one such copy, on
Vercel, built from `main` with the settings in `vercel.json`.

## Response headers

`vercel.json` sets them on Vercel, and `public/_headers` sets the same ones on Netlify
and Cloudflare Pages. Both files are kept by hand, and a test compares their security
headers. On another host, copy them over. The tools work without them, but then nothing
locks the page in, and AVIF and JPEG XL are written on one thread.

| Header                      | What it does here                                                                                   |
| --------------------------- | --------------------------------------------------------------------------------------------------- |
| `Content-Security-Policy`   | Limits the page to its own address, see [below](#the-policy)                                        |
| `Cross-Origin-*`            | Keeps the page apart from other sites; browsers allow threads only then, which two encoders use     |
| `Permissions-Policy`        | No camera, microphone or location                                                                   |
| `Referrer-Policy`           | A link that leads away does not say where it was clicked                                            |
| `X-Content-Type-Options`    | A file is never taken for another kind than the server says                                         |
| `Strict-Transport-Security` | A browser that was here before uses HTTPS only, for a year                                          |
| `Cache-Control`             | A year for `/assets/`, whose names change with their content; a week for fonts, pictures and pdf.js |

Two things to decide yourself:

- **Serve it over HTTPS.** Without it, anyone on the way between you and your visitors
  can change the page. `includeSubDomains` asks for HTTPS on every name below yours as
  well, so take it out if one of them has none.
- **Leave the host's analytics off.** Vercel Analytics and its like add a script that
  reports visits. It never sees a file, but then the page does talk to somebody.

## The policy

The Content-Security-Policy tells the browser that this page loads from its own address
and from no other. The browser suite drives every tool against the finished build, served
with these headers, so the app is known to work under it.

`'wasm-unsafe-eval'` is in there because the image codecs and some decoders of pdf.js are
WebAssembly, which a browser does not compile without it. It allows that and nothing
more: `eval` stays refused, and the suite tries both.

`require-trusted-types-for 'script'` is missing on purpose. pdf.js brings no Trusted Types
policy, so under that directive its worker does not start, and it goes on in the main
thread without saying so. The directive guards places that take text for HTML or code,
and there are none here: no `innerHTML`, no `dangerouslySetInnerHTML`, no `eval`.

### What the policy does not stop

It makes a browser refuse the usual ways to send something out in the background: a
request, a WebSocket, a beacon, or a picture, script, frame or form of another site. A
script that already runs inside the page, one from a dependency that was tampered with
for instance, has two ways left:

- **It can lead the tab somewhere else,** or open a new one, with text in the address.
- **It can open a WebRTC connection.** The server it asks for on the way learns what the
  script puts into the request. A
  [draft of the standard](https://w3c.github.io/webappsec-csp/#directive-webrtc) has a
  directive for this, and Chrome 159 does not know it yet.

Both were tried with these headers in Chrome 159, in December 2026. So the policy is the
second lock. The first is that no code here sends a file anywhere, that every dependency
is pinned to one version and its hash in `package-lock.json`, and that the browser suite
fails when a request leaves for another address.

---

[Back to the README](../README.md)
