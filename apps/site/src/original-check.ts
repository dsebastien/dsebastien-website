import { compareEachCodePoint as compareCodePoints } from '../../plugin/src/publishing/order.ts'
import {
    CHECK_CONCURRENCY,
    canonicalLinksOf,
    comparisonForm,
    judgePost,
    type Answer
} from '../../plugin/src/publishing/originals.ts'
import type { MainSite } from '../../plugin/src/publishing/ports.ts'

// The check of the originals between the two sites (IDX-15, the switch gate
// of ADR 0010): for each note that also exists on the main site, the notes
// page names the post in its canonical link, and the post names itself. If
// each site named the other, search engines would get a loop. A note with no
// post URL (a draft, an article with no post yet) is no mismatch when its
// page names itself: the check lists it apart (issue 193). It only reads:
// `bun run originals` runs it on a built site or on a host, against the live
// main site (`scripts/originals.ts`).

/** A note that also exists on the main site, for the check. */
export interface OriginalNote {
    readonly vaultPath: string
    /** The URL of the page of the note on the notes site. */
    readonly pageUrl: string
    /**
     * The canonical URL of the note on the notes site: what its page names
     * when the note has no post. It is not `pageUrl` when the page is read
     * from another host (the preview host).
     */
    readonly canonicalUrl: string
    /**
     * The post on the main site: the one that the tool verified, else the
     * one that the property `url` of the note names. None without either.
     */
    readonly post?: string
}

/**
 * What the check finds for a note. `mismatch`: the two sites do not name the
 * same URL, or a page cannot be read. `no-post`: the note has no post URL
 * and its page names itself, which is its right state until a post exists.
 */
export interface OriginalFinding {
    readonly path: string
    readonly kind: 'mismatch' | 'no-post'
    readonly message: string
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}

function mismatch(message: string): Omit<OriginalFinding, 'path'> {
    return { kind: 'mismatch', message }
}

/** What the check finds for one note, or `undefined` when the two sites name the post. */
async function findingOf(
    note: OriginalNote,
    notesPage: (note: OriginalNote) => Promise<string>,
    mainSite: MainSite
): Promise<Omit<OriginalFinding, 'path'> | undefined> {
    let page: string
    try {
        page = await notesPage(note)
    } catch (error) {
        return mismatch(`the notes page ${note.pageUrl} cannot be read: ${messageOf(error)}`)
    }
    const named = canonicalLinksOf(page, note.pageUrl)
    const forms = new Set(named.map((link) => comparisonForm(link) ?? link))
    if (note.post === undefined) {
        const own = comparisonForm(note.canonicalUrl) ?? note.canonicalUrl
        return forms.size === 1 && forms.has(own)
            ? { kind: 'no-post', message: 'the note has no post URL: the notes page names itself' }
            : mismatch(
                  `the note has no post URL, and the notes page names ${named.join(', ') || 'nothing'}, not itself (${note.canonicalUrl})`
              )
    }
    if (forms.size !== 1 || !forms.has(note.post)) {
        return mismatch(
            `the notes page names ${named.join(', ') || 'nothing'}, not the post ${note.post}`
        )
    }
    let answer: Answer
    try {
        answer = await mainSite.page(note.post)
    } catch (error) {
        answer = { failure: messageOf(error) }
    }
    const judged = judgePost(note.post, answer)
    return judged.verified ? undefined : mismatch(judged.reason)
}

/**
 * What the check finds, sorted by path: the notes for which the two sites do
 * not name the same URL (`mismatch`), and the notes with no post URL whose
 * page names itself (`no-post`). At most `CHECK_CONCURRENCY` notes are
 * checked at one time. It reads every page with `GET` only.
 *
 * @param notesPage the HTML of the page of a note on the notes site: from a
 * built site or from a host. It throws when the page cannot be read.
 */
export async function originalFindings(
    notes: readonly OriginalNote[],
    notesPage: (note: OriginalNote) => Promise<string>,
    mainSite: MainSite
): Promise<OriginalFinding[]> {
    const findings: OriginalFinding[] = []
    let next = 0
    const worker = async (): Promise<void> => {
        while (next < notes.length) {
            const note = notes[next]
            next += 1
            if (note === undefined) {
                return
            }
            const found = await findingOf(note, notesPage, mainSite)
            if (found !== undefined) {
                findings.push({ path: note.vaultPath, ...found })
            }
        }
    }
    await Promise.all(
        Array.from({ length: Math.min(CHECK_CONCURRENCY, notes.length) }, () => worker())
    )
    return findings.sort((one, two) => compareCodePoints(one.path, two.path))
}
