import { describe, expect, test } from 'bun:test'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sealHead, makeMemoryStores } from '@dsebastien-website/testing'
import { toggleRow, markUnpublish } from '../publishing/center.ts'
import { NOTE, SECOND, git, setUp, JOURNAL } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the unpublish and the takedown, also
// of a moved note, and an activity that another one refuses. It runs the operations of the logic
// on a device with the content store in memory (`makeMemoryStores()`, issue 247): a copy of the
// fixture vault, a copy of the content store and an attachment storage made for the test. The set-
// up is in `center-test-setup.ts`.

describe('the publication center', () => {
    test('unpublishes a marked note with the next publication', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        center.choose((queue, choices) => markUnpublish(queue, choices, NOTE))
        expect(center.label()).toBe('Publish: 1 removal')

        await center.publish()

        const { state } = center
        expect(state.report?.kind === 'publication' ? state.report.report.removed : []).toEqual([
            NOTE
        ])
        expect(state.queue?.new).toContain(NOTE)
    }, 60_000)

    test('takes a note down at once, and checks again', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        await center.takedown([NOTE])

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'takedown' ? state.report.report.takenDown : []).toEqual([
            NOTE
        ])
        expect(state.queue?.new).toContain(NOTE)
    }, 60_000)

    test('a refused takedown changes nothing and says why', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        await center.takedown([NOTE])

        expect(center.state.report).toBeUndefined()
        expect(center.state.error).toContain('is the path of no manifest entry')
    }, 60_000)

    test('takes a moved note down by its new path, before the move is published', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
        await rename(join(vault, NOTE), join(vault, moved))
        await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
        )
        await center.check()
        expect(center.state.queue?.renamed).toEqual([{ from: NOTE, to: moved }])
        expect(center.storePathOf(moved)).toBe(NOTE)

        await center.takedown([moved])

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'takedown' ? state.report.report.takenDown : []).toEqual([
            NOTE
        ])
        expect(state.queue?.new).toContain(moved)
    }, 60_000)

    test('a takedown asked during a publication that moves the note finds it at its new path', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
        await rename(join(vault, NOTE), join(vault, moved))
        await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
        )
        await center.check()

        // The publication applies the move; the takedown waits for its end.
        const publishing = center.publish()
        const takingDown = center.takedown([moved])
        await Promise.all([publishing, takingDown])

        const { state } = center
        expect(state.error).toBeUndefined()
        expect(state.report?.kind === 'takedown' ? state.report.report.takenDown : []).toEqual([
            moved
        ])
        expect(state.queue?.new).toContain(moved)
    }, 60_000)

    test('a takedown after a rename with no check finds the note where the content store has it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const moved = '10 Garden/Moved/Frost dates explained.md'
        await mkdir(join(vault, '10 Garden', 'Moved'), { recursive: true })
        await rename(join(vault, NOTE), join(vault, moved))
        await mkdir(join(vault, JOURNAL, '..'), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NOTE}","kind":"note","time":"2031-04-02T08:00:00Z","to":"${moved}"}\n`
        )
        // Obsidian reports the rename; no check ran since.
        center.noteChanged(moved)

        await center.takedown([moved])

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'takedown' ? center.state.report.report.takenDown : []
        ).toEqual([NOTE])
    }, 60_000)

    test('a check that fails never stops a takedown (PUB-99)', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        // A deny list entry with a folder of its name in another letter case
        // stops every check (GATE-38).
        await writeFile(join(copy, 'configuration.json'), '{"denyList": ["10 garden"]}\n')
        await git('-C', copy, 'commit', '--quiet', '--all', '--message', 'A wrong deny list')
        await sealHead(copy)
        await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')
        center.noteChanged(SECOND)

        await center.takedown([NOTE], [NOTE])

        expect(
            center.state.report?.kind === 'takedown' ? center.state.report.report.takenDown : []
        ).toEqual([NOTE])
        expect(
            center.state.log.some((line) =>
                line.text.startsWith(
                    'Takedown: the check before it failed, so it uses the last check'
                )
            )
        ).toBe(true)
    }, 60_000)

    test('a takedown whose note moved since its dialog stops, and says so', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        await center.takedown([NOTE], ['10 Garden/Elsewhere.md'])

        expect(center.state.report?.kind).toBe('publication')
        expect(center.state.error).toContain('open its dialog again')
    }, 60_000)

    test('a takedown asked during a check runs after it', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        const checking = center.check()
        const takingDown = center.takedown([NOTE])
        await Promise.all([checking, takingDown])

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'takedown' ? center.state.report.report.takenDown : []
        ).toEqual([NOTE])
    }, 60_000)

    test('an activity that another one refuses says why', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        const checking = center.check()
        const pulling = center.pull()
        await Promise.all([checking, pulling])

        expect(center.state.error).toBe(
            'Pull refused: a check runs already. Try again when it ends.'
        )
    }, 60_000)
})
