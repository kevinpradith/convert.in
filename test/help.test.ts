import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { GUIDES } from '../src/help.ts'

/*
  The guides are two long template strings, which is the cheapest way to write
  terminal copy and the easiest to damage without noticing: a reflow over the
  Indonesian one once flattened its command table into a paragraph, and nothing
  failed, because the only test that read a guide asked the English one whether
  the word COMMANDS was in it.

  These are the things that cannot be seen by reading a diff of a 370-line
  string, and each is a defect that actually shipped.
*/

/** The rows of a table in a guide: everything indented under the heading, up to
 *  the blank line that ends the section. */
function rowsUnder(lang: 'en' | 'id', heading: string): string[] {
  const body = GUIDES[lang].split(`\n${heading}\n`)[1]
  assert.ok(body, `${lang}: no ${heading} section`)
  return body
    .split('\n\n')[0]!
    .split('\n')
    .filter((line) => line.trim() !== '')
}

const EN_ROWS = rowsUnder('en', 'COMMANDS')
const ID_ROWS = rowsUnder('id', 'PERINTAH')

test('both guides list the same commands, in the same order', () => {
  const names = (rows: string[]) => rows.map((row) => row.trim().split(/\s/)[0])
  assert.deepEqual(names(ID_ROWS), names(EN_ROWS))
  // One row each. A table that has been reflowed into prose still holds every
  // command name, so counting the names is not enough on its own.
  assert.equal(ID_ROWS.length, EN_ROWS.length)
})

test('every command row fits the width the guides are set to', () => {
  for (const row of [...EN_ROWS, ...ID_ROWS]) {
    assert.ok(row.length <= 88, `${row.length} columns: ${row}`)
  }
})

/*
  The examples are copied a line at a time. The Indonesian ones had run together
  into a paragraph, and four of the English ones were there twice. That each of
  them also works is for test/cli-smoke.py, which runs them.
*/
test('every example is one command, on a line of its own and only once', () => {
  const [english, indonesian] = [rowsUnder('en', 'EXAMPLES'), rowsUnder('id', 'CONTOH')].map(
    (rows) => {
      assert.equal(new Set(rows).size, rows.length)
      return rows.map((row) => {
        const command = /^ {2}convert\.in ([a-z]+) (?!.*convert\.in)/.exec(row)?.[1]
        assert.ok(command, `not one command: ${row}`)
        return command
      })
    },
  )
  assert.deepEqual(indonesian, english)
})

/*
  A flag that is left out here is one that nobody finds, and one that is named
  and does not exist ends in an error. Both have shipped. The flags are read out
  of the parser itself, so a new one counts at once.
*/
test('the guides and docs/cli.md name every flag and command, and no others', async () => {
  const read = (path: string) => readFile(new URL(path, import.meta.url), 'utf8')
  const options = (await read('../src/cli.ts')).matchAll(/^ {6}'?([a-z-]+)'?: \{ type: /gm)
  const flags = Array.from(options, ([, name]) => name!).sort()
  assert.ok(flags.length > 30, `${flags.length} flags found in src/cli.ts`)

  const reference = await read('../docs/cli.md')
  for (const text of [GUIDES.en, GUIDES.id, reference]) {
    const named = Array.from(text.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g), ([, name]) => name!)
    assert.deepEqual([...new Set(named)].sort(), flags, text.trim().split('\n')[0])
  }

  for (const row of EN_ROWS) {
    const command = row.trim().split(/\s/)[0]
    assert.ok(reference.includes(`\n### ${command}\n`), `docs/cli.md: no section on ${command}`)
  }
})

/*
  CONTRIBUTING.md commits the Indonesian to the formal register: `you` is Anda,
  and where KBBI marks a word cak, the standard form is the one that belongs.
  These are the forms that had already reached the guide.
*/
test('the Indonesian guide keeps the formal register', () => {
  const cak = /\b(lu|gue|gua|elo|kamu|nggak|ngga|gak|tapi|cuma|kalau|bikin)\b/i
  for (const line of GUIDES.id.split('\n')) {
    assert.equal(cak.exec(line)?.[0], undefined, `cak form in: ${line}`)
  }
})
