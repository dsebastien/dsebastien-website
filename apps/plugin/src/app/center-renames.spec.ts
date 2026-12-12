import { describe, expect, test } from 'bun:test'
import { appendFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeMemoryStores } from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import { NOTE, SECOND, statOf, setUp, renameNote, tickedMovedNote } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the renames: a ticked note that moves
// after the check, and the ticks that follow a note. It runs the operations of the logic on a
// device with the content store in memory (`makeMemoryStores()`, issue 247): a copy of the fixture
// vault, a copy of the content store and an attachment storage made for the test. The set-up is in
// `center-test-setup.ts`.

describe('the publication center', () => {
    test('publishes a ticked moved note edited after the check with its new text (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        const moved = await tickedMovedNote(vault, center)
        await writeFile(join(vault, moved), 'Yet another text at the new path.\n')
        center.noteChanged(moved, await statOf(vault, moved))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.updated : []
        ).toEqual([moved])
        expect(await Bun.file(join(copy, 'notes', moved)).text()).toContain('Yet another text')
    }, 60_000)

    test('a ticked new note renamed after the check is published at its new path (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const renamed = '10 Garden/Frost calendar.md'
        await renameNote(vault, center, NOTE, renamed)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            renamed
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([])
        expect(await Bun.file(join(copy, 'notes', renamed)).exists()).toBe(true)
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    test('the tick of a renamed note follows it through a check (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const renamed = '10 Garden/Frost calendar.md'
        await renameNote(vault, center, NOTE, renamed)

        await center.check()

        expect(center.state.choices.include).toEqual([renamed])
        expect(center.label()).toBe('Publish: 1 new')
    }, 60_000)

    test('a ticked note moved into a folder that is never published is left out with one plain line (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, toggleRow(queue, choices, NOTE), SECOND))
        const locked = '90 Locked Shed/Frost dates explained.md'
        await renameNote(vault, center, NOTE, locked)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut : []).toEqual([
            `"${locked}" was not published: it is now in a folder that is never published.`
        ])
        expect(JSON.stringify(await readdir(copy, { recursive: true }))).not.toContain('Frost')
        expect(state.log.map((line) => line.text)).toContain(
            `Publication: left out: "${locked}" was not published: it is now in a folder that is never published.`
        )
    }, 60_000)

    test('attack: a rename moves no tick to a note made after it at the old path (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        const draft = '10 Garden/Drafts/Private draft.md'
        await renameNote(vault, center, NOTE, draft)
        await writeFile(join(vault, NOTE), '# A new public note\n\nPublic text.\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            NOTE
        ])
        expect(await Bun.file(join(copy, 'notes', draft)).exists()).toBe(false)
    }, 60_000)

    test('attack: a tick given after a rename stays on its path, and the tick of before follows the note (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        const renamed = '10 Garden/Frost calendar.md'
        await renameNote(vault, center, NOTE, renamed)
        // Another note is made at the old path, with no check since.
        await writeFile(join(vault, NOTE), '# Another note\n')
        center.noteChanged(NOTE, await statOf(vault, NOTE))

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            renamed
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    test('attack: a rename and a rename back move no tick to an unticked note (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        const aside = '10 Garden/Aside.md'
        await renameNote(vault, center, NOTE, aside)
        await renameNote(vault, center, aside, NOTE)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(await Bun.file(join(copy, 'notes', NOTE)).exists()).toBe(false)
    }, 60_000)

    test('many ticked notes moved into a folder that is never published are all left out, and the others are published (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        const texts = (center.state.queue?.new ?? [])
            .filter((path) => path.startsWith('50 Field guide/Text/') && path.endsWith('.md'))
            .slice(0, 9)
        expect(texts).toHaveLength(9)
        center.choose((queue, choices) =>
            texts.reduce(
                (ticks, path) => toggleRow(queue, ticks, path),
                toggleRow(queue, choices, SECOND)
            )
        )
        for (const path of texts) {
            await renameNote(
                vault,
                center,
                path,
                path.replace('50 Field guide/', '90 Locked Shed/')
            )
        }

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'publication' ? state.report.report.published : []).toEqual([
            SECOND
        ])
        expect(state.report?.kind === 'publication' ? state.report.leftOut?.length : 0).toBe(9)
    }, 120_000)

    test('a published note renamed after the check moves, and its ticked update follows it (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await appendFile(join(vault, NOTE), 'A paragraph for the update.\n')
        await center.check()
        expect(center.label()).toBe('Publish: 1 update')
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await renameNote(vault, center, NOTE, moved)

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report.report : undefined
        expect(report?.moved).toEqual([{ from: NOTE, to: moved }])
        expect(report?.updated).toEqual([moved])
        expect(await Bun.file(join(copy, 'notes', moved)).text()).toContain(
            'A paragraph for the update.'
        )
    }, 60_000)
})
