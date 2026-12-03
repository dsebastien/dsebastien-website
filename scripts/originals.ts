import { readFile } from 'node:fs/promises'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { SITE_ORIGIN } from '@dsebastien-website/resolver'
import { readPublishedNotes } from '../apps/site/src/content-store.ts'
import { originalFindings, type OriginalNote } from '../apps/site/src/original-check.ts'
import { CHECK_TIME_LIMIT, postOf } from '../apps/plugin/src/publishing/originals.ts'
import { httpsMainSite, requestWith } from '../apps/plugin/src/publishing/node/main-site.ts'

// The check of the originals between the two sites (IDX-15, the switch gate
// of ADR 0010, issue 55): for each published note of a type that the main
// site also publishes, the notes page names the post in its canonical link,
// and the post on the live main site names itself. A note that the Ghost
// Publish plugin posted is checked whatever its type.
//
//     bun run originals --content-store <folder> (--dist <folder> | --base <address>)
//
// `--content-store` is a copy of the content store: its manifest and its
// cleaned notes say which notes to check (a type with an original, or the
// property `public_ghost_blog_news_url`, by `postOf()`: a news note that the
// Ghost Publish plugin skips and that names no post is not checked) and which post the tool verified
// (else the property of the cleaned note names it). `--dist` reads the notes pages from a built
// site (`-/note/<id>.html`); `--base` asks a host for them (the preview host,
// or the real host after the switch), at the canonical path of each note. It
// only reads, with `GET`. It prints one line per note for which the two
// sites do not name the same URL, and ends with the code 1 when there is
// one. A note with no post URL whose page names itself is no mismatch
// (issue 193): the check prints such notes after the mismatches, and they do
// not change the code.

const { values } = parseArgs({
    options: {
        'content-store': { type: 'string' },
        'dist': { type: 'string' },
        'base': { type: 'string' }
    },
    strict: true
})

const store = values['content-store']
const dist = values.dist
const base = values.base?.replace(/\/+$/u, '')
if (store === undefined || (dist === undefined) === (base === undefined)) {
    console.error(
        'usage: bun run originals --content-store <folder> (--dist <folder> | --base <address>)'
    )
    process.exit(2)
}

const published = await readPublishedNotes(resolve(store))
const notes: (OriginalNote & { readonly file: string })[] = []
for (const note of published) {
    const cleaned = await readFile(join(resolve(store), 'notes', note.vaultPath), 'utf8')
    const found = postOf(cleaned, note.noteType)
    if (!found.inScope) {
        continue
    }
    const post = note.original ?? found.url
    notes.push({
        vaultPath: note.vaultPath,
        pageUrl: `${base ?? SITE_ORIGIN}${note.path}`,
        canonicalUrl: `${SITE_ORIGIN}${note.path}`,
        file: note.file,
        ...(post === undefined ? {} : { post })
    })
}

const request = requestWith(base?.startsWith('http://') === true ? httpGet : httpsGet)
const files = new Map(notes.map((note) => [note.vaultPath, note.file]))
const notesPage = async (note: OriginalNote): Promise<string> => {
    if (dist !== undefined) {
        return await readFile(join(resolve(dist), files.get(note.vaultPath) ?? ''), 'utf8')
    }
    const answer = await request(note.pageUrl, CHECK_TIME_LIMIT)
    if (answer.status !== 200) {
        throw new Error(`it answers ${String(answer.status)}`)
    }
    return answer.body
}

const findings = await originalFindings(notes, notesPage, httpsMainSite())
const mismatches = findings.filter((finding) => finding.kind === 'mismatch')
const withoutPost = findings.filter((finding) => finding.kind === 'no-post')
for (const finding of mismatches) {
    console.error(`${finding.path}: ${finding.message}`)
}
if (withoutPost.length > 0) {
    console.error(
        `Notes with no post on the main site (${String(withoutPost.length)}): the page of each names itself. No mismatch.`
    )
    for (const finding of withoutPost) {
        console.error(`  ${finding.path}`)
    }
}
console.error(
    `${String(notes.length)} notes that also exist on the main site, ${String(mismatches.length)} where the two sites do not name the same URL, ${String(withoutPost.length)} with no post`
)
process.exit(mismatches.length === 0 ? 0 : 1)
