import { describe, expect, spyOn, test } from 'bun:test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeMemoryStores } from '@dsebastien-website/testing'
import { EDITS_FILE } from '../publishing/edits.ts'
import type { Device } from '../publishing/ports.ts'
import { rowsOf, toggleRow } from '../publishing/center.ts'
import { ignoredByProperties } from '../publishing/guards.ts'
import type { PublicationQueue } from '../publishing/queue.ts'
import { EXCLUSION_NOT_CHECKED, EXCLUSION_NOT_DONE, exclusionTitle } from './center.ts'
import { queueAfterExclusion } from './lists-after-run.ts'
import { git, NOTE, PLAN, RAIN, renameNote, SECOND, setUp } from './center-test-setup.ts'

// Never publish a single note or canvas (issue 225): the menus and the rows of the center set or
// remove the property `publish_ignore` of a note, or the ignored path of a canvas. Since issue 270
// (R174), the property of a note is the whole change: no scan of the vault, no commit, no event in
// the log of the edits and no check; the lists follow for that note only. An agent and the command
// line keep the logged edit.

/** What a device did since the last `reset`: the listings of the vault (a scan) and the pushes. */
interface Counts {
    lists: number
    pushes: number
}

/** The device with its listings of the vault and its pushes counted. */
function counting(counts: Counts): (device: Device) => Device {
    const vaultOf = (vault: Device['vault']): Device['vault'] => ({
        ...vault,
        list: async (folder) => {
            counts.lists += 1
            return await vault.list(folder)
        },
        listNames: async (folder) => {
            counts.lists += 1
            return await vault.listNames(folder)
        },
        forRun: () => vaultOf(vault.forRun())
    })
    return (device) => ({
        ...device,
        vault: vaultOf(device.vault),
        store: {
            ...device.store,
            commitAndPush: async (...args) => {
                counts.pushes += 1
                await device.store.commitAndPush(...args)
            }
        }
    })
}

/** The commit of the copy and its log of the edits. */
async function copyState(copy: string): Promise<string> {
    const edits = await readFile(join(copy, EDITS_FILE), 'utf8').catch(() => '')
    return `${await git('-C', copy, 'rev-parse', 'HEAD')}\n${edits}`
}

describe('never publish a note (issue 225)', () => {
    test('a new note that is excluded gets the property, leaves the lists and never enters a plan', async () => {
        await using stores = await makeMemoryStores()
        const counts = { lists: 0, pushes: 0 }
        const { vault, copy, center } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            counting(counts)
        )
        await center.check()
        if (center.state.error !== undefined) throw new Error(center.state.error)
        expect(center.state.queue?.new).toContain(SECOND)
        const checks = (): number =>
            center.state.log.filter((line) => line.text.startsWith('Check started')).length
        const before = checks()
        const stored = await copyState(copy)
        counts.lists = 0

        const review = await center.reviewExclusion('ignore', [SECOND])
        if (review === undefined) throw new Error(center.state.error)
        // No published note leaves: no dialog is needed.
        expect(review.published).toEqual([])
        await center.applyExclusion(review)

        expect(center.state.error).toBeUndefined()
        expect(await readFile(join(vault, SECOND), 'utf8')).toContain('publish_ignore: true')
        expect(center.state.queue?.new).not.toContain(SECOND)
        expect(center.isExcluded(SECOND)).toBe(true)
        // The property is the whole change (issue 270): no scan, no commit, no event, no check.
        expect(counts).toEqual({ lists: 0, pushes: 0 })
        expect(await copyState(copy)).toBe(stored)
        expect(checks()).toBe(before)
        // Ticking the row of a note that is not in the lists changes no plan.
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        expect(center.plan()?.publish ?? []).not.toContain(SECOND)
        expect(center.state.queue?.new).not.toContain(SECOND)
    }, 120_000)

    test('a published note that is excluded shows its review, then leaves at the next publication only', async () => {
        await using stores = await makeMemoryStores()
        const counts = { lists: 0, pushes: 0 }
        const { vault, copy, center } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            counting(counts)
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const checks = (): number =>
            center.state.log.filter((line) => line.text.startsWith('Check started')).length
        const before = checks()
        const stored = await copyState(copy)
        counts.lists = 0
        counts.pushes = 0

        const review = await center.reviewExclusion('ignore', [NOTE])
        if (review === undefined) throw new Error(center.state.error)
        expect(review.published).toEqual([NOTE])
        expect(review.attachments).toEqual([])
        // The review writes nothing: Cancel changes nothing.
        expect(await readFile(join(vault, NOTE), 'utf8')).not.toContain('publish_ignore')
        expect(center.isExcluded(NOTE)).toBe(false)
        await center.applyExclusion(review)

        expect(center.state.error).toBeUndefined()
        expect(await readFile(join(vault, NOTE), 'utf8')).toContain('publish_ignore: true')
        expect(counts).toEqual({ lists: 0, pushes: 0 })
        expect(await copyState(copy)).toBe(stored)
        expect(checks()).toBe(before)
        // Nothing left the site yet: the note waits in the removals of the next publication.
        expect(center.state.queue?.toRemove).toEqual([NOTE])
        expect(center.state.queue?.unchanged).not.toContain(NOTE)
        expect(center.isExcluded(NOTE)).toBe(true)
        const marked = rowsOf(center.state.queue ?? failure(), center.state.choices).toRemove
        expect(marked.map((one) => one.path)).toEqual([NOTE])
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.toRemove).toEqual([])
        expect(center.state.queue?.unchanged).not.toContain(NOTE)
        // The guard is the property alone: the next check agrees.
        await center.check()
        expect(center.state.queue?.new).not.toContain(NOTE)
        expect(center.state.queue?.toRemove).toEqual([])
    }, 180_000)

    test('the review of a published note names the attachments that only it uses, from the manifest', async () => {
        await using stores = await makeMemoryStores()
        const counts = { lists: 0, pushes: 0 }
        const { center } = await setUp(stores, true, undefined, undefined, counting(counts))
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, PLAN))
        await center.publish()
        if (center.state.error !== undefined) throw new Error(center.state.error)
        counts.lists = 0

        const review = await center.reviewExclusion('ignore', [PLAN, SECOND])

        expect(review?.published).toEqual([PLAN])
        expect(review?.attachments).toEqual(['Attachments/garden-plan.png'])
        expect(review?.paths).toEqual([SECOND, PLAN])
        expect(counts.lists).toBe(0)
    }, 180_000)

    test('the author publishes an excluded note again: no property is left, and it is not ticked', async () => {
        await using stores = await makeMemoryStores()
        const counts = { lists: 0, pushes: 0 }
        const { vault, copy, center } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            counting(counts)
        )
        await center.check()
        const excluded = await center.reviewExclusion('ignore', [SECOND])
        if (excluded === undefined) throw new Error(center.state.error)
        await center.applyExclusion(excluded)
        expect(center.state.queue?.new).not.toContain(SECOND)
        const stored = await copyState(copy)
        counts.lists = 0

        const again = await center.reviewExclusion('unignore', [SECOND])
        if (again === undefined) throw new Error(center.state.error)
        // Nothing leaves the site.
        expect(again.published).toEqual([])
        await center.applyExclusion(again)

        expect(center.state.error).toBeUndefined()
        // No `publish_ignore: false` stays behind.
        expect(await readFile(join(vault, SECOND), 'utf8')).not.toContain('publish_ignore')
        expect(center.isExcluded(SECOND)).toBe(false)
        expect(counts).toEqual({ lists: 0, pushes: 0 })
        expect(await copyState(copy)).toBe(stored)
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
        // Its text is the published text again: an unchanged note, as a check finds it.
        expect(center.state.queue?.unchanged).toContain(NOTE)
        await center.check()
        expect(center.state.queue?.unchanged).toContain(NOTE)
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
        expect(review.paths).toEqual([NOTE, SECOND].sort())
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

        expect(second?.paths).toEqual([NOTE])
    }, 180_000)
})

describe('the exclusion of notes in the center, more (issue 225)', () => {
    test('a batch of three notes writes three properties, with no commit and no push (issue 270)', async () => {
        await using stores = await makeMemoryStores()
        const counts = { lists: 0, pushes: 0 }
        const { vault, copy, center } = await setUp(
            stores,
            true,
            undefined,
            undefined,
            counting(counts)
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const paths = [NOTE, SECOND, RAIN]
        const review = await center.reviewExclusion('ignore', paths)
        if (review === undefined) throw new Error(center.state.error)
        expect(review.paths).toHaveLength(3)
        const stored = await copyState(copy)
        counts.lists = 0
        counts.pushes = 0

        await center.applyExclusion(review)

        expect(center.state.error).toBeUndefined()
        expect(counts).toEqual({ lists: 0, pushes: 0 })
        expect(await copyState(copy)).toBe(stored)
        for (const path of paths) {
            expect(await readFile(join(vault, path), 'utf8')).toContain('publish_ignore: true')
        }
        expect(center.state.queue?.toRemove).toEqual([NOTE])
    }, 180_000)

    test('an agent keeps the logged edit: its ignore is an event of the log, in a commit (issue 270)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()

        await center.serve({ tool: 'ignore', path: SECOND })

        expect(await readFile(join(vault, SECOND), 'utf8')).toContain('publish_ignore: true')
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain('Edit: ignore')
        expect(await readFile(join(copy, EDITS_FILE), 'utf8')).toContain(SECOND)
    }, 180_000)

    test('"Publish again" and "Never publish" work before the first check', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        const text = await readFile(join(vault, SECOND), 'utf8')
        await writeFile(join(vault, SECOND), text.replace('---\n', '---\npublish_ignore: true\n'))
        expect(center.isExcluded(SECOND)).toBe(true)
        expect(center.state.queue).toBeUndefined()

        const again = await center.reviewExclusion('unignore', [SECOND])
        if (again === undefined) throw new Error(center.state.error)
        expect(again.paths).toHaveLength(1)
        await center.applyExclusion(again)

        expect(center.state.error).toBeUndefined()
        expect(await readFile(join(vault, SECOND), 'utf8')).not.toContain('publish_ignore')
        expect(center.isExcluded(SECOND)).toBe(false)

        const never = await center.reviewExclusion('ignore', [NOTE])
        if (never === undefined) throw new Error(center.state.error)
        await center.applyExclusion(never)
        expect(await readFile(join(vault, NOTE), 'utf8')).toContain('publish_ignore: true')
    }, 180_000)

    test('a review that fails shows one plain sentence, and the details go to the console', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores, true, undefined, undefined, (device) => ({
            ...device,
            store: {
                ...device.store,
                list: () => Promise.reject(new Error('the manifest folder is not readable'))
            }
        }))
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            // Before the first check, the manifest says which notes are published.
            const review = await center.reviewExclusion('ignore', [SECOND])

            expect(review).toBeUndefined()
            expect(center.state.error).toBe(EXCLUSION_NOT_CHECKED)
            expect(center.state.error).not.toContain('manifest')
            expect(warn.mock.calls.flat().join(' ')).toContain(
                'the manifest folder is not readable'
            )
        } finally {
            warn.mockRestore()
        }
    }, 180_000)

    test('a note whose property cannot be written shows one plain sentence, and nothing is written', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        await writeFile(join(vault, SECOND), '---\n{ title: Compost }\n---\nText.\n')
        const review = await center.reviewExclusion('ignore', [SECOND])
        if (review === undefined) throw new Error(center.state.error)
        const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
        try {
            await center.applyExclusion(review)

            expect(center.state.error).toBe(EXCLUSION_NOT_DONE)
            expect(center.state.error).not.toMatch(/YAML|flow form/u)
            expect(warn.mock.calls.flat().join(' ')).toContain('flow form')
            expect(await readFile(join(vault, SECOND), 'utf8')).not.toContain('publish_ignore')
            expect(center.state.queue?.new).toContain(SECOND)
        } finally {
            warn.mockRestore()
        }
    }, 180_000)

    test('an excluded note that is renamed or moved stays excluded: the property goes with it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        const review = await center.reviewExclusion('ignore', [SECOND])
        if (review === undefined) throw new Error(center.state.error)
        await center.applyExclusion(review)
        const moved = '20 Library/Compost basics, moved.md'

        await renameNote(vault, center, SECOND, moved)

        expect(center.isExcluded(moved)).toBe(true)
        expect(center.isExcluded(SECOND)).toBe(false)
        await center.check()
        expect(center.state.queue?.new).not.toContain(moved)
        expect(center.state.queue?.new).not.toContain(SECOND)
    }, 180_000)

    test('a note with False, which the cache cannot tell from false, is read as the guard reads it: excluded', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        const text = await readFile(join(vault, SECOND), 'utf8')
        await writeFile(join(vault, SECOND), text.replace('---\n', '---\npublish_ignore: False\n'))
        // The cache gives the boolean false; the guard excludes the note (its text is not `false`).
        await center.readGuard(SECOND)
        expect(center.isExcluded(SECOND)).toBe(true)

        const again = await center.reviewExclusion('unignore', [SECOND])
        if (again === undefined) throw new Error(center.state.error)
        expect(again.paths).toEqual([SECOND])
        await center.applyExclusion(again)

        expect(center.state.error).toBeUndefined()
        expect(await readFile(join(vault, SECOND), 'utf8')).not.toContain('publish_ignore')
        center.noteChanged(SECOND)
        expect(center.isExcluded(SECOND)).toBe(false)
        // The exact text `false` does not exclude, as the guard reads it.
        const plain = await readFile(join(vault, NOTE), 'utf8')
        await writeFile(join(vault, NOTE), plain.replace('---\n', '---\npublish_ignore: false\n'))
        await center.readGuard(NOTE)
        expect(center.isExcluded(NOTE)).toBe(false)
    }, 180_000)

    test('the reading of the property agrees with the guard: any case of the key, any value but false', () => {
        expect(ignoredByProperties({ publish_ignore: true })).toBe(true)
        expect(ignoredByProperties({ Publish_Ignore: 'yes' })).toBe(true)
        expect(ignoredByProperties({ publish_ignore: 1 })).toBe(true)
        expect(ignoredByProperties({ publish_ignore: null })).toBe(true)
        expect(ignoredByProperties({ publish_ignore: false })).toBe(false)
        expect(ignoredByProperties({ publish_ignore: 'false' })).toBe(false)
        expect(ignoredByProperties({ title: 'A' })).toBe(false)
        expect(ignoredByProperties(undefined)).toBe(false)
    })
})

describe('the rows after an exclusion from the menus (issue 270)', () => {
    const queueOf = (lists: Partial<PublicationQueue>): PublicationQueue => {
        const queue = {
            behind: 2,
            changed: [],
            missing: [],
            movedEdited: [],
            olderThanPublished: [],
            new: [],
            pairings: [],
            proposals: [],
            renamed: [],
            technicalUpdates: [],
            tooLarge: [],
            toRemove: [],
            unchanged: [],
            unpublished: [],
            unpublishedUnderGuard: [],
            ...lists
        }
        return { ...queue, counts: { changed: 0, new: 0, toRemove: 0, unchanged: 0 } }
    }
    const ignore = (path: string) => ({ path, action: 'ignore' as const, publishedText: false })

    test('the target of a pending move leaves the moves: its entry waits in the removals', () => {
        const queue = queueOf({
            changed: ['B.md'],
            renamed: [
                { from: 'A.md', to: 'B.md' },
                { from: 'C.md', to: 'D.md' }
            ],
            unchanged: ['D.md']
        })

        const next = queueAfterExclusion(queue, [ignore('B.md')])

        expect(next.renamed).toEqual([{ from: 'C.md', to: 'D.md' }])
        expect(next.toRemove).toEqual(['A.md'])
        expect(next.changed).toEqual([])
        expect(next.counts).toEqual({ changed: 0, new: 0, toRemove: 1, unchanged: 1 })
        expect(next.behind).toBe(2)
    })

    test('a candidate of a pairing leaves the pairing, and comes back with no pairing when published again', () => {
        const queue = queueOf({
            new: ['B.md', 'E.md'],
            missing: ['A.md'],
            toRemove: ['A.md'],
            pairings: [
                { from: 'A.md', to: 'B.md' },
                { from: 'F.md', to: 'E.md' }
            ]
        })

        const next = queueAfterExclusion(queue, [ignore('B.md')])
        expect(next.pairings).toEqual([{ from: 'F.md', to: 'E.md' }])
        expect(next.new).toEqual(['E.md'])
        expect(next.toRemove).toEqual(['A.md'])
        expect(next.missing).toEqual(['A.md'])

        const again = queueAfterExclusion(next, [
            { path: 'B.md', action: 'unignore', publishedText: false }
        ])
        // The next check pairs it again: the lists show it as a candidate meanwhile.
        expect(again.new).toEqual(['B.md', 'E.md'])
        expect(again.pairings).toEqual([{ from: 'F.md', to: 'E.md' }])
        expect(again.toRemove).toEqual(['A.md'])
    })

    test('a path that is only in the removals or missing keeps its row', () => {
        const queue = queueOf({ toRemove: ['A.md', 'G.md'], missing: ['G.md'] })

        const next = queueAfterExclusion(queue, [ignore('A.md'), ignore('G.md')])

        expect(next.toRemove).toEqual(['A.md', 'G.md'])
        expect(next.missing).toEqual(['G.md'])
    })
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
