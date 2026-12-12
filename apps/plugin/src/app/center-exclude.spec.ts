import { describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeMemoryStores } from '@dsebastien-website/testing'
import { rowsOf, toggleRow } from '../publishing/center.ts'
import { exclusionTitle } from './center.ts'
import { git, NOTE, SECOND, setUp } from './center-test-setup.ts'

// Never publish a single note or canvas (issue 225): the menus and the rows of the center set or
// remove the property `publish_ignore` of a note, or the ignored path of a canvas, through the
// edit of the settings of the content store (R114), with the lists that follow at once (issue 220).

describe('never publish a note (issue 225)', () => {
    test('a new note that is excluded gets the property, leaves the lists and never enters a plan', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        if (center.state.error !== undefined) throw new Error(center.state.error)
        expect(center.state.queue?.new).toContain(SECOND)
        const checks = (): number =>
            center.state.log.filter((line) => line.text.startsWith('Check started')).length
        const before = checks()

        const review = await center.reviewExclusion('ignore', [SECOND])
        if (review === undefined) throw new Error(center.state.error)
        // No published note leaves: no dialog is needed.
        expect(review.published).toEqual([])
        await center.applyExclusion(review)

        expect(center.state.error).toBeUndefined()
        expect(await readFile(join(vault, SECOND), 'utf8')).toContain('publish_ignore: true')
        expect(center.state.queue?.new).not.toContain(SECOND)
        expect(center.isExcluded(SECOND)).toBe(true)
        expect(checks()).toBe(before)
        // Ticking the row of a note that is not in the lists changes no plan.
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.plan()?.publish ?? []).not.toContain(SECOND)
        expect(center.state.queue?.new).not.toContain(SECOND)
    }, 120_000)

    test('a published note that is excluded shows its review, then leaves at the next publication only', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        const review = await center.reviewExclusion('ignore', [NOTE])
        if (review === undefined) throw new Error(center.state.error)
        expect(review.published).toEqual([NOTE])
        // The review writes nothing: Cancel changes nothing.
        expect(await readFile(join(vault, NOTE), 'utf8')).not.toContain('publish_ignore')
        const before = await git('-C', copy, 'rev-parse', 'HEAD')
        expect(center.isExcluded(NOTE)).toBe(false)
        await center.applyExclusion(review)

        expect(center.state.error).toBeUndefined()
        expect(await readFile(join(vault, NOTE), 'utf8')).toContain('publish_ignore: true')
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).not.toBe(before)
        // Nothing left the site yet: the note waits in the removals of the next publication.
        expect(center.state.queue?.toRemove).toEqual([NOTE])
        expect(center.isExcluded(NOTE)).toBe(true)
        const marked = rowsOf(center.state.queue ?? failure(), center.state.choices).toRemove
        expect(marked.map((one) => one.path)).toEqual([NOTE])
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.toRemove).toEqual([])
        expect(center.state.queue?.unchanged).not.toContain(NOTE)
    }, 180_000)

    test('the author publishes an excluded note again: no property is left, and it is not ticked', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        const excluded = await center.reviewExclusion('ignore', [SECOND])
        if (excluded === undefined) throw new Error(center.state.error)
        await center.applyExclusion(excluded)
        expect(center.state.queue?.new).not.toContain(SECOND)

        const again = await center.reviewExclusion('unignore', [SECOND])
        if (again === undefined) throw new Error(center.state.error)
        // Nothing leaves the site.
        expect(again.published).toEqual([])
        await center.applyExclusion(again)

        expect(center.state.error).toBeUndefined()
        // No `publish_ignore: false` stays behind.
        expect(await readFile(join(vault, SECOND), 'utf8')).not.toContain('publish_ignore')
        expect(center.isExcluded(SECOND)).toBe(false)
        const row = rowsOf(center.state.queue ?? failure(), center.state.choices).new.find(
            (one) => one.path === SECOND
        )
        expect(row?.ticked).toBe(false)
        expect(center.plan()?.publish ?? []).not.toContain(SECOND)
    }, 180_000)

    test('a note that is excluded and published again before the publication stays published, with no review', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const excluded = await center.reviewExclusion('ignore', [NOTE])
        if (excluded === undefined) throw new Error(center.state.error)
        await center.applyExclusion(excluded)

        const again = await center.reviewExclusion('unignore', [NOTE])
        if (again === undefined) throw new Error(center.state.error)
        expect(again.published).toEqual([])
        await center.applyExclusion(again)

        expect(center.state.error).toBeUndefined()
        expect(await readFile(join(vault, NOTE), 'utf8')).not.toContain('publish_ignore')
        expect(center.state.queue?.toRemove).toEqual([])
        expect(center.state.queue?.unchanged.concat(center.state.queue.changed)).toContain(NOTE)
    }, 180_000)

    test('several notes at once: one review of the published ones, and every note gets the property', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        const review = await center.reviewExclusion('ignore', [SECOND, NOTE])
        if (review === undefined) throw new Error(center.state.error)
        // Only the published note is in the review.
        expect(review.published).toEqual([NOTE])
        expect(review.reviews.map((one) => one.path)).toEqual([NOTE, SECOND].sort())
        await center.applyExclusion(review)

        expect(center.state.error).toBeUndefined()
        for (const path of [NOTE, SECOND]) {
            expect(await readFile(join(vault, path), 'utf8')).toContain('publish_ignore: true')
            expect(center.isExcluded(path)).toBe(true)
        }
        expect(center.state.queue?.toRemove).toEqual([NOTE])
        expect(center.state.queue?.new).not.toContain(SECOND)
    }, 180_000)

    test('a path that is excluded already is left out of a batch', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        const first = await center.reviewExclusion('ignore', [SECOND])
        if (first === undefined) throw new Error(center.state.error)
        await center.applyExclusion(first)

        const second = await center.reviewExclusion('ignore', [SECOND, NOTE])

        expect(second?.reviews.map((one) => one.path)).toEqual([NOTE])
    }, 180_000)
})

describe('the titles of the menus of the exclusion (issue 225)', () => {
    test('they name a note, a canvas, or several, and the way back', () => {
        expect(exclusionTitle('ignore', ['A.md'])).toBe('Never publish this note')
        expect(exclusionTitle('ignore', ['A.canvas'])).toBe('Never publish this canvas')
        expect(exclusionTitle('unignore', ['A.md'])).toBe('Publish this note again')
        expect(exclusionTitle('unignore', ['A.canvas'])).toBe('Publish this canvas again')
        expect(exclusionTitle('ignore', ['A.md', 'B.md'])).toBe('Never publish these notes')
        expect(exclusionTitle('ignore', ['A.md', 'B.canvas'])).toBe(
            'Never publish these notes and canvases'
        )
    })
})

function failure(): never {
    throw new Error('no lists')
}
