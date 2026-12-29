## What this changes

<!-- What someone using the tools would notice, not the diff. -->

## Why

<!-- Link the issue if there is one: Fixes #123. If not, say what went wrong or was
     missing. -->

## Checks

<!-- Tick what you ran and leave the rest empty. CONTRIBUTING.md says how to run each. -->

- [ ] `npm run typecheck`, `npm run format:check`, `npm test` and `npm run build`
- [ ] There is a test that fails without this change
- [ ] Touched `src/core/` or the command line: `npm run test:cli`
- [ ] Touched encryption: `python3 test/encryption-audit.py fixtures`
- [ ] Touched the window, the headers or pdf.js: `npm run test:browser`
- [ ] Both guides, the documents and `CHANGELOG.md` still say what the code does
- [ ] Added a dependency: the notices that `npm run build` wrote are in the commit

## Anything left undone

<!-- A known limit, a case that is not covered, something for an issue of its own. -->
