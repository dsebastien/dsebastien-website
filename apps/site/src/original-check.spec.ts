import { describe, expect, test } from 'bun:test'
import type { PageAnswer } from '../../plugin/src/publishing/ports.ts'
import { originalFindings, type OriginalNote } from './original-check.ts'

// The check of the originals between the two sites (IDX-15, the switch gate
// of ADR 0010): for each note that also exists on the main site, the notes
// page names the post, and the post names itself. The two sites are stubbed:
// no test reaches the real main site.

const POST = 'https://www.dsebastien.net/a-post/'
const PAGE = 'https://notes.dsebastien.net/Writing/A+post'

function head(canonical: string): string {
    return `<html><head><link rel="canonical" href="${canonical}"></head></html>`
}

function note(options: Partial<OriginalNote> = {}): OriginalNote {
    return {
        vaultPath: 'Writing/A post.md',
        pageUrl: PAGE,
        canonicalUrl: PAGE,
        post: POST,
        ...options
    }
}

/** The main site of a test: the page of each URL, or no answer. */
function mainSite(pages: Record<string, PageAnswer>) {
    const asked: string[] = []
    return {
        asked,
        site: {
            page: (url: string) => {
                asked.push(url)
                const page = pages[url]
                return page === undefined
                    ? Promise.reject(new Error('no network'))
                    : Promise.resolve(page)
            }
        }
    }
}

const SELF = { [POST]: { status: 200, url: POST, body: head(POST) } }

describe('the check of the originals between the two sites', () => {
    test('finds nothing when the notes page names the post and the post names itself', async () => {
        const { site, asked } = mainSite(SELF)
        expect(await originalFindings([note()], () => Promise.resolve(head(POST)), site)).toEqual(
            []
        )
        expect(asked).toEqual([POST])
    })

    test('lists a notes page that names itself', async () => {
        const { site } = mainSite(SELF)
        const findings = await originalFindings([note()], () => Promise.resolve(head(PAGE)), site)
        expect(findings.map((finding) => finding.path)).toEqual(['Writing/A post.md'])
        expect(findings[0]?.message).toContain(`names ${PAGE}`)
    })

    test('lists a post that names the notes site: a loop', async () => {
        const { site } = mainSite({ [POST]: { status: 200, url: POST, body: head(PAGE) } })
        const findings = await originalFindings([note()], () => Promise.resolve(head(POST)), site)
        expect(findings).toHaveLength(1)
        expect(findings[0]?.message).toContain('loop')
    })

    test('lists a post that cannot be read', async () => {
        const { site } = mainSite({})
        const findings = await originalFindings([note()], () => Promise.resolve(head(POST)), site)
        expect(findings[0]?.message).toContain('no network')
    })

    test('a finding of a note with a post URL is a mismatch', async () => {
        const { site } = mainSite(SELF)
        const findings = await originalFindings([note()], () => Promise.resolve(head(PAGE)), site)
        expect(findings.map((finding) => finding.kind)).toEqual(['mismatch'])
    })

    test('lists a note without a post URL apart when its page names itself, and asks the main site nothing for it', async () => {
        const { site, asked } = mainSite(SELF)
        const { post: _post, ...without } = note()
        const findings = await originalFindings([without], () => Promise.resolve(head(PAGE)), site)
        expect(findings).toEqual([
            {
                path: 'Writing/A post.md',
                kind: 'no-post',
                message: 'the note has no post URL: the notes page names itself'
            }
        ])
        expect(asked).toEqual([])
    })

    test('a note without a post URL names itself also when the page is read from another host', async () => {
        const { site } = mainSite(SELF)
        const { post: _post, ...without } = note({
            pageUrl: 'https://preview.example/Writing/A+post'
        })
        const findings = await originalFindings([without], () => Promise.resolve(head(PAGE)), site)
        expect(findings.map((finding) => finding.kind)).toEqual(['no-post'])
    })

    test('a note without a post URL whose page names the host that it was read from is a mismatch', async () => {
        const { site } = mainSite(SELF)
        const preview = 'https://preview.example/Writing/A+post'
        const { post: _post, ...without } = note({ pageUrl: preview })
        const named = await originalFindings([without], () => Promise.resolve(head(preview)), site)
        expect(named.map((finding) => finding.kind)).toEqual(['mismatch'])
        const relative = await originalFindings(
            [without],
            () => Promise.resolve(head('/Writing/A+post')),
            site
        )
        expect(relative.map((finding) => finding.kind)).toEqual(['mismatch'])
    })

    test('a note without a post URL whose page names itself two times names one URL', async () => {
        const { site } = mainSite(SELF)
        const { post: _post, ...without } = note()
        const findings = await originalFindings(
            [without],
            () =>
                Promise.resolve(
                    `<html><head><link rel="canonical" href="${PAGE}"><link rel="canonical" href="${PAGE}"></head></html>`
                ),
            site
        )
        expect(findings.map((finding) => finding.kind)).toEqual(['no-post'])
    })

    test('a note without a post URL names itself with the escapes of its path', async () => {
        const { site } = mainSite(SELF)
        const own = "https://notes.dsebastien.net/Writing/No%2C+it's+(a)+post"
        const { post: _post, ...without } = note({ pageUrl: own, canonicalUrl: own })
        const findings = await originalFindings(
            [without],
            () => Promise.resolve(head(own.replace("'", '&#39;'))),
            site
        )
        expect(findings.map((finding) => finding.kind)).toEqual(['no-post'])
    })

    test('a note without a post URL whose page names another URL is a mismatch', async () => {
        const { site, asked } = mainSite(SELF)
        const { post: _post, ...without } = note()
        const findings = await originalFindings([without], () => Promise.resolve(head(POST)), site)
        expect(findings.map((finding) => finding.kind)).toEqual(['mismatch'])
        expect(findings[0]?.message).toContain('no post URL')
        expect(findings[0]?.message).toContain(`names ${POST}, not itself (${PAGE})`)
        expect(asked).toEqual([])
    })

    test('a note without a post URL whose page names no URL, or two, is a mismatch', async () => {
        const { site } = mainSite(SELF)
        const { post: _post, ...without } = note()
        const none = await originalFindings(
            [without],
            () => Promise.resolve('<html><head></head></html>'),
            site
        )
        expect(none.map((finding) => finding.kind)).toEqual(['mismatch'])
        expect(none[0]?.message).toContain('names nothing')
        const two = await originalFindings(
            [without],
            () =>
                Promise.resolve(
                    `<html><head><link rel="canonical" href="${PAGE}"><link rel="canonical" href="${POST}"></head></html>`
                ),
            site
        )
        expect(two.map((finding) => finding.kind)).toEqual(['mismatch'])
    })

    test('a note without a post URL whose page cannot be read is a mismatch', async () => {
        const { site } = mainSite(SELF)
        const { post: _post, ...without } = note()
        const findings = await originalFindings(
            [without],
            () => Promise.reject(new Error('it answers 500')),
            site
        )
        expect(findings.map((finding) => finding.kind)).toEqual(['mismatch'])
    })

    test('lists a notes page that cannot be read', async () => {
        const { site } = mainSite(SELF)
        const findings = await originalFindings(
            [note()],
            () => Promise.reject(new Error('the notes page answers 404')),
            site
        )
        expect(findings[0]?.message).toContain('404')
    })

    test('lists the notes by path', async () => {
        const { site } = mainSite(SELF)
        const findings = await originalFindings(
            [note({ vaultPath: 'B.md' }), note({ vaultPath: 'A.md' })],
            () => Promise.resolve(head(PAGE)),
            site
        )
        expect(findings.map((finding) => finding.path)).toEqual(['A.md', 'B.md'])
    })
})
