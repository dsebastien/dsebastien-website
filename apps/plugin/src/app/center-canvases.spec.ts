import { describe, expect, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    FIXTURE_NOTE_TYPES,
    makeMemoryStores,
    testDevice,
    testPull
} from '@dsebastien-website/testing'
import type { TestStores } from '@dsebastien-website/testing'
import {
    rowsOf,
    setTicks,
    toggleRow,
    toggleTechnical,
    markUnpublish,
    withheldCardsText
} from '../publishing/center.ts'
import type { Row } from '../publishing/center.ts'
import type { Device } from '../publishing/ports.ts'
import { edit as editOf, plan as planOf, publish as publishOf } from '../publishing/tool.ts'
import { fileNoteTypes } from '../publishing/node/device.ts'
import { PublicationCenter } from './center.ts'
import {
    NOTE,
    SECOND,
    git,
    statOf,
    planOfAgent,
    setUp,
    JOURNAL,
    storeText
} from './center-test-setup.ts'
import type { Setup } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the canvases. It runs the operations
// of the logic on a device with the content store in memory (`makeMemoryStores()`, issue 247): a
// copy of the fixture vault, a copy of the content store and an attachment storage made for the
// test. The set-up is in `center-test-setup.ts`.

describe('the canvases in the publication center (issues 163 and 164)', () => {
    const BOARD = 'Boards/One.canvas'
    const MOVED_BOARD = 'Boards/Two.canvas'
    const OTHER = 'Boards/Three.canvas'
    const NEW_BOARD = 'Boards/Four.canvas'
    const LOCKED_BOARD = '90 Locked Shed/Hidden.canvas'
    /** A text of a card of a canvas that a guard excludes: it never shows in the center. */
    const SECRET = 'A card text that stays in the vault'
    const box = { x: 0, y: 0, width: 100, height: 100 }
    const board = (nodes: Record<string, unknown>[]): string => JSON.stringify({ nodes, edges: [] })

    /** Three published canvases: one that is edited, one that is a technical update, one that moves. */
    async function withCanvases(
        stores: TestStores,
        moved: boolean,
        wrap?: Parameters<typeof setUp>[4]
    ): Promise<Setup> {
        const setup = await setUp(stores, true, undefined, undefined, wrap)
        await mkdir(join(setup.vault, 'Boards'), { recursive: true })
        await writeFile(
            join(setup.vault, BOARD),
            board([{ id: 't', type: 'text', text: 'one', ...box }])
        )
        await writeFile(
            join(setup.vault, OTHER),
            board([{ id: 'f', type: 'file', file: SECOND, ...box }])
        )
        if (moved) {
            await writeFile(
                join(setup.vault, MOVED_BOARD),
                board([{ id: 't', type: 'text', text: 'two', ...box }])
            )
        }
        const device = testDevice({
            vault: setup.vault,
            contentStore: setup.copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
        const include = moved ? [BOARD, OTHER, MOVED_BOARD] : [BOARD, OTHER]
        const first = await planOf(device, { include })
        await publishOf(device, first.id, {
            time: '2031-03-01T08:00:00Z',
            device: 'garden-shed',
            face: 'command-line'
        })
        // An edit of one canvas, and the note of a card of another is published.
        await writeFile(
            join(setup.vault, BOARD),
            board([{ id: 't', type: 'text', text: 'edited', ...box }])
        )
        const second = await planOf(device, { include: [SECOND], hold: [BOARD] })
        await publishOf(device, second.id, {
            time: '2031-03-02T08:00:00Z',
            device: 'garden-shed',
            face: 'command-line'
        })
        if (moved) {
            await mkdir(join(setup.vault, 'Elsewhere'), { recursive: true })
            await rename(join(setup.vault, MOVED_BOARD), join(setup.vault, 'Elsewhere/Two.canvas'))
            await mkdir(dirnameOf(join(setup.vault, JOURNAL)), { recursive: true })
            await writeFile(
                join(setup.vault, JOURNAL),
                `{"from":"${MOVED_BOARD}","kind":"note","time":"2031-03-03T08:00:00Z","to":"Elsewhere/Two.canvas"}\n`
            )
        }
        return setup
    }

    const dirnameOf = (path: string): string => join(path, '..')

    /** The cleaned canvases and the manifest entries of the copy, by name. */
    async function canvasesOf(copy: string): Promise<Map<string, string>> {
        const found = new Map<string, string>()
        for (const entry of await readdir(copy, { recursive: true, withFileTypes: true })) {
            const path = join(entry.parentPath, entry.name)
            const name = path.slice(copy.length + 1).replaceAll('\\', '/')
            if (entry.isFile() && (name.startsWith('canvases/') || name.startsWith('manifest/'))) {
                found.set(name, await readFile(path, 'utf8'))
            }
        }
        return found
    }

    /** The state of the center as text, with its maps, to search for a text that must not be there. */
    const stateText = (center: PublicationCenter): string =>
        JSON.stringify(center.state, (_key, value: unknown) =>
            value instanceof Map ? [...value] : value instanceof Set ? [...value] : value
        )

    /** The published canvases, and a new canvas, a canvas in a folder of the deny list. */
    async function withNewCanvas(
        stores: TestStores,
        wrap?: Parameters<typeof setUp>[4]
    ): Promise<Setup> {
        const setup = await withCanvases(stores, false, wrap)
        await writeFile(
            join(setup.vault, NEW_BOARD),
            board([
                { id: 't', type: 'text', text: 'four', ...box },
                { id: 'f', type: 'file', file: NOTE, ...box, y: 200 },
                { id: 'l', type: 'link', url: 'obsidian://open?vault=x', ...box, y: 400 }
            ])
        )
        await writeFile(
            join(setup.vault, LOCKED_BOARD),
            board([{ id: 't', type: 'text', text: SECRET, ...box }])
        )
        return setup
    }

    test('a check lists the canvases in the lists of their state, with the defaults of a note', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await withNewCanvas(stores)

        await center.check()

        const { queue, choices } = center.state
        expect(queue?.new).toContain(NEW_BOARD)
        expect(queue?.new).not.toContain(LOCKED_BOARD)
        expect(queue?.changed).toEqual([BOARD, OTHER])
        expect(queue?.technicalUpdates).toEqual([OTHER])
        if (queue === undefined) throw new Error('no queue')
        const rows = rowsOf(queue, choices)
        // A new canvas is not ticked; an edited canvas and a technical update are.
        expect(rows.new.find((one) => one.path === NEW_BOARD)?.ticked).toBe(false)
        expect(rows.changed.map((one) => [one.path, one.group, one.ticked])).toEqual([
            [BOARD, 'changed', true],
            [OTHER, 'technical', true]
        ])
        expect(center.label()).toBe('Publish: 2 updates')
        expect(stateText(center)).not.toContain(SECRET)
        expect(stateText(center)).not.toContain(LOCKED_BOARD)
    }, 120_000)

    test('publishes a ticked canvas and the changed ones, and reports their addresses', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        expect(center.label()).toBe('Publish: 1 new, 2 updates')

        await center.publish()

        const { state } = center
        expect(state.error).toBeUndefined()
        const report = state.report?.kind === 'publication' ? state.report.report : undefined
        expect(report?.published).toEqual([NEW_BOARD])
        expect(report?.updated).toEqual([BOARD, OTHER])
        expect(state.report?.addresses.map((one) => one.url)).toEqual([
            'https://notes.dsebastien.net/Boards/Four.canvas',
            'https://notes.dsebastien.net/Boards/One.canvas',
            'https://notes.dsebastien.net/Boards/Three.canvas'
        ])
        const stored = await canvasesOf(copy)
        expect(stored.get(`canvases/${NEW_BOARD}`)).toContain('"text": "four"')
        expect(stored.get(`canvases/${BOARD}`)).toContain('"text": "edited"')
        for (const path of [NEW_BOARD, BOARD, OTHER]) {
            expect(state.queue?.unchanged).toContain(path)
        }
        expect(center.label()).toBe('Nothing to publish')
        expect([...stored.keys()].join()).not.toContain('Hidden')
    }, 120_000)

    test('an unticked edited canvas and an unticked technical update stay as they are live', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await withCanvases(stores, false)
        const before = await canvasesOf(copy)
        await center.check()
        center.choose((queue, choices) =>
            toggleTechnical(toggleRow(queue, toggleRow(queue, choices, NOTE), BOARD))
        )
        expect(center.label()).toBe('Publish: 1 new')

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const after = await canvasesOf(copy)
        for (const [name, text] of before) {
            expect(after.get(name), name).toBe(text)
        }
        expect(after.get(`canvases/${BOARD}`)).toContain('"text": "one"')
    }, 120_000)

    test('unpublishes a marked canvas with the next publication, and takes a canvas down at once', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await withCanvases(stores, false)
        await center.check()
        center.choose((queue, choices) => markUnpublish(queue, choices, BOARD))
        expect(center.label()).toBe('Publish: 1 update, 1 removal')

        await center.publish()

        expect(center.state.error).toBeUndefined()
        let stored = await canvasesOf(copy)
        expect(stored.has(`canvases/${BOARD}`)).toBe(false)
        const entry = [...stored.values()].find((text) => text.includes(`"path": "${BOARD}"`))
        expect(entry).toContain('"state": "unpublished"')
        expect(center.state.queue?.unpublished).toContain(BOARD)

        await center.takedown([OTHER])

        expect(center.state.error).toBeUndefined()
        expect(center.state.report?.kind).toBe('takedown')
        stored = await canvasesOf(copy)
        expect([...stored.keys()].filter((name) => name.includes('Three'))).toEqual([])
        // Only its gone entry names it (issue 224): its paths, no card, no text.
        const naming = [...stored.values()].filter((text) => text.includes(OTHER))
        expect(naming.length).toBe(1)
        expect(JSON.parse(naming[0] ?? '{}')).toMatchObject({
            attachments: [],
            links: [],
            path: OTHER,
            state: 'unpublished'
        })
    }, 120_000)

    test('a publication gives one line per canvas with withheld cards, in the view only', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const report = center.state.report
        const withheld = report?.kind === 'publication' ? (report.withheldCards ?? []) : []
        expect(withheld).toEqual([
            {
                path: NEW_BOARD,
                cards: 2,
                files: [NOTE],
                addresses: ['obsidian://open?vault=x']
            }
        ])
        expect(withheld.map(withheldCardsText)).toEqual([
            `"${NEW_BOARD}": 2 cards will show "Not published": "${NOTE}"; addresses that cannot show: "obsidian://open?vault=x"`
        ])
        // The run log never names the notes of a withheld card.
        const log = center.state.log.map((line) => line.text).join('\n')
        expect(log).not.toContain(NOTE)
        expect(log).not.toContain('obsidian://')
    }, 120_000)

    test('a canvas on the ignored paths or in a folder of the deny list is never selectable, and shows no card', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await withNewCanvas(stores)
        await writeFile(
            join(vault, NEW_BOARD),
            board([{ id: 't', type: 'text', text: SECRET, ...box }])
        )
        await center.check()
        const review = await center.reviewSetting({ action: 'ignore', path: NEW_BOARD })
        expect(review).toMatchObject({ removes: [], affects: [] })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()

        const { queue } = center.state
        if (queue === undefined) throw new Error('no queue')
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])
        expect(queue.new).not.toContain(NEW_BOARD)
        // No tick and no select button reaches a guarded canvas.
        for (const path of [NEW_BOARD, LOCKED_BOARD]) {
            center.choose((one, choices) => toggleRow(one, choices, path))
        }
        center.choose((one, choices) =>
            setTicks(one, choices, [...one.new, NEW_BOARD, LOCKED_BOARD], true)
        )
        expect(center.state.choices.include).not.toContain(NEW_BOARD)
        expect(center.state.choices.include).not.toContain(LOCKED_BOARD)
        const planned = center.plan()
        expect([...(planned?.publish ?? []), ...(planned?.update ?? [])]).not.toContain(NEW_BOARD)
        expect([...(planned?.publish ?? []), ...(planned?.update ?? [])]).not.toContain(
            LOCKED_BOARD
        )
        expect(stateText(center)).not.toContain(SECRET)
        expect(stateText(center)).not.toContain(LOCKED_BOARD)
    }, 120_000)

    test('a canvas is excluded and published again like a note: the ignored paths, no file of the vault', async () => {
        await using stores = await makeMemoryStores()
        // The listings of the vault (a scan) and the pushes (issue 270).
        const counts = { lists: 0, pushes: 0 }
        const { vault, copy, center } = await withNewCanvas(stores, (device) => {
            const vaultOf = (one: Device['vault']): Device['vault'] => ({
                ...one,
                list: async (folder) => {
                    counts.lists += 1
                    return await one.list(folder)
                },
                forRun: () => vaultOf(one.forRun())
            })
            return {
                ...device,
                vault: vaultOf(device.vault),
                store: {
                    ...device.store,
                    commitAndPush: async (...args) => {
                        counts.pushes += 1
                        await device.store.commitAndPush(...args)
                    }
                }
            }
        })
        await center.check()
        const before = await readFile(join(vault, NEW_BOARD), 'utf8')
        const checks = (): number =>
            center.state.log.filter((line) => line.text.startsWith('Check started')).length
        const checked = checks()
        counts.lists = 0
        counts.pushes = 0

        const never = await center.reviewExclusion('ignore', [NEW_BOARD])
        if (never === undefined) throw new Error(center.state.error)
        expect(never.published).toEqual([])
        await center.applyExclusion(never)

        expect(center.state.error).toBeUndefined()
        // The commit of the configuration stays (R129), with no scan and no check (issue 270).
        expect(counts).toEqual({ lists: 0, pushes: 1 })
        expect(checks()).toBe(checked)
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain('Edit: ignore')
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])
        expect(center.isExcluded(NEW_BOARD)).toBe(true)
        expect(center.state.queue?.new).not.toContain(NEW_BOARD)
        expect(await readFile(join(vault, NEW_BOARD), 'utf8')).toBe(before)

        const again = await center.reviewExclusion('unignore', [NEW_BOARD])
        if (again === undefined) throw new Error(center.state.error)
        await center.applyExclusion(again)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.ignoredPaths).toEqual([])
        expect(center.isExcluded(NEW_BOARD)).toBe(false)
        expect(counts).toEqual({ lists: 0, pushes: 2 })
        expect(checks()).toBe(checked)
        // Listed again, and not ticked (rule 2).
        expect(center.state.queue?.new).toContain(NEW_BOARD)
        expect(center.state.choices.include).not.toContain(NEW_BOARD)
    }, 180_000)

    test('an excluded canvas that is moved stays excluded: the rename journal moves its entry (rule 4)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await withNewCanvas(stores)
        await center.check()
        const review = await center.reviewExclusion('ignore', [NEW_BOARD])
        if (review === undefined) throw new Error(center.state.error)
        await center.applyExclusion(review)
        const moved = 'Elsewhere/Four.canvas'
        await mkdir(join(vault, 'Elsewhere'), { recursive: true })
        await rename(join(vault, NEW_BOARD), join(vault, moved))
        await mkdir(dirnameOf(join(vault, JOURNAL)), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${NEW_BOARD}","kind":"note","time":"2031-03-03T08:00:00Z","to":"${moved}"}
`
        )

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.new).not.toContain(moved)
        expect(center.state.queue?.new).not.toContain(NEW_BOARD)
        // The menus read the entry of the list as the journal moved it.
        expect(center.state.settings?.ignoredPaths).toEqual([moved])
        expect(center.isExcluded(moved)).toBe(true)
        // "Publish this canvas again" works on the new path, before a publication wrote the list.
        const again = await center.reviewExclusion('unignore', [moved])
        if (again === undefined) throw new Error(center.state.error)
        expect(again.paths).toEqual([moved])
        await center.applyExclusion(again)
        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.ignoredPaths).toEqual([])
        expect(center.isExcluded(moved)).toBe(false)
        expect(center.state.queue?.new).toContain(moved)
    }, 180_000)

    test('a published canvas that is excluded shows in the review of the published ones', async () => {
        await using stores = await makeMemoryStores()
        // The listings of the vault: a check lists it (issue 270).
        const counts = { lists: 0 }
        const { center } = await withCanvases(stores, true, (device) => {
            const vaultOf = (one: Device['vault']): Device['vault'] => ({
                ...one,
                list: async (folder) => {
                    counts.lists += 1
                    return await one.list(folder)
                },
                forRun: () => vaultOf(one.forRun())
            })
            return { ...device, vault: vaultOf(device.vault) }
        })
        await center.check()

        const review = await center.reviewExclusion('ignore', [BOARD])

        expect(review?.published).toEqual([BOARD])
        if (review === undefined) throw new Error(center.state.error)
        await center.applyExclusion(review)
        expect(center.state.error).toBeUndefined()
        // It waits in the removals of the next publication, as a note does (issue 270).
        expect(center.state.queue?.toRemove).toContain(BOARD)
        expect(center.state.queue?.changed).not.toContain(BOARD)
        expect(center.isExcluded(BOARD)).toBe(true)

        // Published again before the publication: its edited text keeps its update held (rule 12).
        const again = await center.reviewExclusion('unignore', [BOARD])
        if (again === undefined) throw new Error(center.state.error)
        await center.applyExclusion(again)
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.toRemove).not.toContain(BOARD)
        expect(center.state.queue?.changed).toContain(BOARD)
        expect(center.state.queue?.movedEdited).toContain(BOARD)
        // The next check lists it the same way.
        await center.check()
        expect(center.state.queue?.changed).toContain(BOARD)
        expect(center.state.queue?.movedEdited).toContain(BOARD)

        // The commit of a canvas changed the copy: a takedown checks it again first.
        const never = await center.reviewExclusion('ignore', [BOARD])
        if (never === undefined) throw new Error(center.state.error)
        await center.applyExclusion(never)
        counts.lists = 0
        await center.takedown([OTHER])
        expect(center.state.error).toBeUndefined()
        expect(counts.lists).toBeGreaterThan(0)
    }, 180_000)

    test('an unignore of a canvas is refused without its confirmation, and applied with it', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await withNewCanvas(stores)
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: NEW_BOARD })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: ignore (applied)'
        )

        // An agent asks: a proposal, which applies nothing.
        const asked = await center.serve({ tool: 'unignore', path: NEW_BOARD })
        expect((JSON.parse(asked.output) as { edit: { state: string } }).edit.state).toBe(
            'proposed'
        )
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])
        // A change from the settings while that proposal is open is refused.
        expect(await center.reviewSetting({ action: 'unignore', path: NEW_BOARD })).toBeUndefined()
        expect(center.state.error).toContain('proposal')
        const proposal = center.state.queue?.proposals[0]
        if (proposal === undefined) throw new Error('no proposal')
        await center.rejectProposal(proposal)
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])

        // A dialog that showed another review applies nothing.
        const review = await center.reviewSetting({ action: 'unignore', path: NEW_BOARD })
        expect(review).toMatchObject({ removes: [], affects: [], candidates: 1, inside: [] })
        if (review === undefined) throw new Error(center.state.error)
        const rejected = await git('-C', copy, 'rev-parse', 'HEAD')
        await center.changeSetting({ ...review, candidates: 0, inside: [BOARD] })
        expect(center.state.error).toContain('nothing is applied')
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(rejected)
        expect(center.state.settings?.ignoredPaths).toEqual([NEW_BOARD])

        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: unignore (confirmed)\n\nDevice: garden-shed\nFace: plugin\n'
        )
        expect(center.state.settings?.ignoredPaths).toEqual([])
        // The canvas is listed again, and never selected by itself.
        expect(center.state.queue?.new).toContain(NEW_BOARD)
        expect(center.state.choices.include).not.toContain(NEW_BOARD)
        expect(center.plan()?.publish).not.toContain(NEW_BOARD)
    }, 180_000)

    test('an unignore of a canvas that is still published holds its edit until the author ticks it', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await withCanvases(stores, false)
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: BOARD })
        expect(ignore).toMatchObject({ removes: [BOARD] })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.toRemove).toEqual([BOARD])

        const review = await center.reviewSetting({ action: 'unignore', path: BOARD })
        expect(review).toMatchObject({ candidates: 0, inside: [BOARD] })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        const { queue, choices } = center.state
        if (queue === undefined) throw new Error('no queue')
        expect(queue.changed).toContain(BOARD)
        const row = rowsOf(queue, choices).changed.find((one) => one.path === BOARD)
        expect(row?.ticked).toBe(false)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect((await canvasesOf(copy)).get(`canvases/${BOARD}`)).toContain('"text": "one"')
    }, 180_000)

    test('a moved canvas and a new note go out in one publication from the center', async () => {
        await using stores = await makeMemoryStores()
        const { copy, center } = await withCanvases(stores, true)
        const before = (await canvasesOf(copy)).get(`canvases/${MOVED_BOARD}`)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        const planned = await planOfAgent(center, [NOTE])
        // The moved canvas is no update: only the edited one and the technical update are.
        expect(planned.plan.update).toEqual([BOARD, OTHER])
        expect(planned.plan.move).toEqual([{ from: MOVED_BOARD, to: 'Elsewhere/Two.canvas' }])
        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        ).toEqual([NOTE])
        const after = await canvasesOf(copy)
        // The stored cleaned canvas moves as it is: no new text of the vault.
        expect(after.has(`canvases/${MOVED_BOARD}`)).toBe(false)
        expect(before).toBeDefined()
        expect(after.get('canvases/Elsewhere/Two.canvas')).toBe(before)
        const entry = [...after.values()].find((text) =>
            text.includes('"path": "Elsewhere/Two.canvas"')
        )
        expect(entry).toContain(`"path": "${MOVED_BOARD}"`)
    }, 120_000)

    test('a moved and edited canvas moves, and its edit stays out of the store', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withCanvases(stores, true)
        await writeFile(
            join(vault, 'Elsewhere/Two.canvas'),
            board([{ id: 't', type: 'text', text: 'edited after the move', ...box }])
        )
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const after = await canvasesOf(copy)
        expect(after.get('canvases/Elsewhere/Two.canvas')).toContain('"text": "two"')
        expect([...after.values()].join()).not.toContain('edited after the move')
        // Its update waits for a tick, as for a moved note whose text changed (R67).
        const entry = [...after.values()].find((text) =>
            text.includes('"path": "Elsewhere/Two.canvas"')
        )
        expect(entry).toContain('"updateHeld": true')
    }, 120_000)

    test('a canvas moved into a folder of the deny list goes out from the center', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withCanvases(stores, true)
        const locked = '90 Locked Shed/Two.canvas'
        await rename(join(vault, 'Elsewhere/Two.canvas'), join(vault, locked))
        const file = join(vault, JOURNAL)
        await writeFile(
            file,
            (await readFile(file, 'utf8')) +
                `{"from":"Elsewhere/Two.canvas","kind":"note","time":"2031-03-04T08:00:00Z","to":"${locked}"}\n`
        )
        await center.check()

        await center.publish()

        expect(center.state.error).toBeUndefined()
        const after = await canvasesOf(copy)
        expect([...after.keys()].filter((name) => name.includes('Two.canvas'))).toEqual([])
        expect([...after.values()].join()).not.toContain('Two.canvas')
    }, 120_000)

    test('a canvas that moved does not stop the forced removal of a note under a guard', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withCanvases(stores, true)
        const locked = '90 Locked Shed/Compost basics.md'
        await rename(join(vault, SECOND), join(vault, locked))
        const file = join(vault, JOURNAL)
        await writeFile(
            file,
            (await readFile(file, 'utf8')) +
                `{"from":"${SECOND}","kind":"note","time":"2031-03-04T08:00:00Z","to":"${locked}"}
`
        )
        await center.check()

        await center.publish()

        // The note under the guard must leave the store, whatever else waits.
        const names = [...(await canvasesOf(copy)).values()].join()
        expect(center.state.error ?? '').not.toContain('A canvas moved')
        expect(names).not.toContain('Compost basics')
    }, 120_000)

    /** A second center on the same vault and copy: Obsidian opened again, or another window. */
    function centerAgain(stores: TestStores, vault: string, copy: string): PublicationCenter {
        let minute = 30
        return new PublicationCenter({
            device: () =>
                testDevice({
                    vault,
                    contentStore: copy,
                    attachmentStorage: stores.attachmentStorage,
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
                }),
            pull: () => testPull({ contentStore: copy }),
            now: () => new Date(Date.UTC(2031, 3, 1, 9, minute++)),
            deviceName: 'garden-shed',
            stat: (path) => statOf(vault, path)
        })
    }

    test('attack: the hold of an unignored published canvas survives Obsidian opened again', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withCanvases(stores, false)
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: BOARD })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        // While the canvas is ignored, the author writes a private card in it.
        await writeFile(
            join(vault, BOARD),
            board([{ id: 't', type: 'text', text: SECRET, ...box }])
        )
        await center.check()
        const review = await center.reviewSetting({ action: 'unignore', path: BOARD })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()
        const first = center.state.queue
        if (first === undefined) throw new Error('no queue')
        expect(
            rowsOf(first, center.state.choices).changed.find((one) => one.path === BOARD)?.ticked
        ).toBe(false)

        // Obsidian is opened again before the next publication.
        const again = centerAgain(stores, vault, copy)
        await again.check()
        const { queue, choices } = again.state
        if (queue === undefined) throw new Error(again.state.error)
        expect(queue.changed).toContain(BOARD)
        const row = rowsOf(queue, choices).changed.find((one) => one.path === BOARD)
        const ticked = row?.ticked
        // The author publishes what the center ticks (here: the other canvases).
        await again.publish()
        expect(again.state.error).toBeUndefined()
        // Rule 12: nothing of the canvas leaves the vault by itself.
        expect(JSON.stringify([...(await canvasesOf(copy))])).not.toContain(SECRET)
        expect(ticked).toBe(false)
    }, 180_000)

    // What the author ticked is published as it is at the click (decision
    // of the author, issue 223): the ticked path, also with another canvas.
    test('a ticked new canvas that changed after the check is published as it is at the click (issue 223)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        // Another program writes another canvas at the same path.
        const later = 'A card written after the check'
        await writeFile(
            join(vault, NEW_BOARD),
            board([{ id: 't', type: 'text', text: later, ...box }])
        )

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(JSON.stringify([...(await canvasesOf(copy))])).toContain(later)
    }, 120_000)

    test('attack: a ticked new canvas that a run ignored after the check is not published', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
        const event = await editOf(
            device,
            { action: 'ignore', path: NEW_BOARD },
            { time: '2031-04-01T07:00:00Z', device: 'garden-shed', face: 'command-line' }
        )
        expect(event.state).toBe('applied')

        await center.publish()

        expect([...(await canvasesOf(copy)).keys()].join()).not.toContain('Four')
    }, 120_000)

    test('attack: a note that takes the address of a ticked new canvas is not published with it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withNewCanvas(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NEW_BOARD))
        await writeFile(join(vault, `${NEW_BOARD}.md`), `# ${SECRET}\n`)

        await center.publish()

        expect(await storeText(copy)).not.toContain(SECRET)
        expect([...(await canvasesOf(copy)).keys()].join()).not.toContain('Four')
        const published =
            center.state.report?.kind === 'publication' ? center.state.report.report.published : []
        expect(published).not.toContain(NEW_BOARD)
        expect(published).not.toContain(`${NEW_BOARD}.md`)
    }, 120_000)

    test('attack: publish, unpublish a note of a card, ignore, unignore: no card text stays', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await withCanvases(stores, false)
        const MARK = 'Shed card words'
        await writeFile(
            join(vault, BOARD),
            board([
                { id: 't', type: 'text', text: MARK, ...box },
                { id: 'f', type: 'file', file: SECOND, ...box, y: 200 }
            ])
        )
        await center.check()
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(await storeText(copy)).toContain(MARK)

        await center.check()
        center.choose((queue, choices) => markUnpublish(queue, choices, SECOND))
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect((await canvasesOf(copy)).get(`canvases/${BOARD}`) ?? '').not.toContain(SECOND)

        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path: BOARD })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(await storeText(copy)).not.toContain(MARK)

        await center.check()
        const review = await center.reviewSetting({ action: 'unignore', path: BOARD })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()
        expect(center.state.choices.include).not.toContain(BOARD)
        await center.publish()
        expect(await storeText(copy)).not.toContain(MARK)
    }, 240_000)

    /**
     * A published canvas that the author ignores, fills with a private card
     * and takes off the ignored paths again, with no publication between
     * (rule 12 of "The edits of the guards", issue 164).
     */
    async function unignoredWithSecret(
        stores: TestStores,
        path: string = BOARD,
        nodes: Record<string, unknown>[] = [{ id: 't', type: 'text', text: SECRET, ...box }]
    ): Promise<Setup> {
        const setup = await withCanvases(stores, false)
        const { vault, center } = setup
        await center.check()
        const ignore = await center.reviewSetting({ action: 'ignore', path })
        if (ignore === undefined) throw new Error(center.state.error)
        await center.changeSetting(ignore)
        await writeFile(join(vault, path), board(nodes))
        await center.check()
        const review = await center.reviewSetting({ action: 'unignore', path })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        expect(center.state.error).toBeUndefined()
        return setup
    }

    /** The row of a path in "Changed" of a center. */
    function changedRow(center: PublicationCenter, path: string): Row | undefined {
        const { queue, choices } = center.state
        if (queue === undefined) throw new Error(center.state.error)
        return rowsOf(queue, choices).changed.find((one) => one.path === path)
    }

    /** The stored entry of a vault path, as data. */
    async function entryOf(copy: string, path: string): Promise<Record<string, unknown>> {
        for (const [name, text] of await canvasesOf(copy)) {
            const entry = JSON.parse(text) as Record<string, unknown>
            if (name.startsWith('manifest/') && entry['path'] === path) return entry
        }
        throw new Error(`no entry of ${path}`)
    }

    test('the hold of an unignored canvas is stored: a check, another window and the logic keep it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        expect((await entryOf(copy, BOARD))['updateHeld']).toBe(true)
        // A check of the same center (its choices reconciled with the new lists).
        await center.check()
        expect(center.state.queue?.movedEdited).toEqual([BOARD])
        expect(changedRow(center, BOARD)).toMatchObject({ group: 'movedEdited', ticked: false })
        expect(center.state.choices.hold).not.toContain(BOARD)
        // Another window, open at the same time.
        const other = centerAgain(stores, vault, copy)
        await other.check()
        expect(changedRow(other, BOARD)?.ticked).toBe(false)
        // A plan without paths of the logic (the command line, an agent) holds it too.
        const device = testDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage,
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES)
        })
        const planned = await planOf(device, { include: [] })
        expect(planned.plan.update).not.toContain(BOARD)
        expect(planned.plan.update).toContain(OTHER)
    }, 180_000)

    test('a publication of other notes keeps the hold of an unignored canvas', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        await center.check()
        await center.publish()
        expect(center.state.error).toBeUndefined()
        const report = center.state.report
        expect(report?.kind === 'publication' ? report.report.updated : []).toEqual([OTHER])
        expect(await storeText(copy)).not.toContain(SECRET)
        expect((await entryOf(copy, BOARD))['updateHeld']).toBe(true)

        const again = centerAgain(stores, vault, copy)
        await again.check()
        expect(changedRow(again, BOARD)).toMatchObject({ group: 'movedEdited', ticked: false })
        await again.publish()
        expect(await storeText(copy)).not.toContain(SECRET)
    }, 240_000)

    test('a rename of an unignored canvas keeps its hold', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        const to = 'Elsewhere/One.canvas'
        await mkdir(join(vault, 'Elsewhere'), { recursive: true })
        await rename(join(vault, BOARD), join(vault, to))
        await mkdir(dirnameOf(join(vault, JOURNAL)), { recursive: true })
        await writeFile(
            join(vault, JOURNAL),
            `{"from":"${BOARD}","kind":"note","time":"2031-04-01T10:00:00Z","to":"${to}"}\n`
        )
        await center.check()
        expect(center.state.queue?.movedEdited).toEqual([to])
        expect(changedRow(center, to)?.ticked).toBe(false)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        expect(await storeText(copy)).not.toContain(SECRET)
        // The move is published; the text still waits, in a new window too.
        const again = centerAgain(stores, vault, copy)
        await again.check()
        expect(again.state.queue?.renamed).toEqual([])
        expect(changedRow(again, to)).toMatchObject({ group: 'movedEdited', ticked: false })
        expect((await entryOf(copy, to))['updateHeld']).toBe(true)
    }, 240_000)

    test('the hold of an unignored canvas ends when the author ticks it and publishes it', async () => {
        await using stores = await makeMemoryStores()
        const { vault, copy, center } = await unignoredWithSecret(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, BOARD))
        expect(changedRow(center, BOARD)?.ticked).toBe(true)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        // The author chose it: the card is published, and the mark is gone.
        expect(await storeText(copy)).toContain(SECRET)
        expect((await entryOf(copy, BOARD))['updateHeld']).toBeUndefined()

        // A later edit is the edit of a published canvas: ticked by default.
        await writeFile(
            join(vault, BOARD),
            board([{ id: 't', type: 'text', text: 'later words', ...box }])
        )
        const again = centerAgain(stores, vault, copy)
        await again.check()
        expect(changedRow(again, BOARD)).toMatchObject({ group: 'changed', ticked: true })
    }, 240_000)

    test('an unignored canvas with its published text is a technical update, which carries no new text', async () => {
        await using stores = await makeMemoryStores()
        // The canvas of the technical update, ignored and taken off with its text as published.
        const nodes = [{ id: 'f', type: 'file', file: SECOND, ...box }]
        const { copy, center } = await unignoredWithSecret(stores, OTHER, nodes)
        expect((await entryOf(copy, OTHER))['updateHeld']).toBeUndefined()
        await center.check()
        expect(center.state.queue?.technicalUpdates).toEqual([OTHER])
        expect(changedRow(center, OTHER)).toMatchObject({ group: 'technical', ticked: true })
        const before = (await canvasesOf(copy)).get(`canvases/${OTHER}`)
        await center.publish()
        expect(center.state.error).toBeUndefined()
        // The same source: only the card of the note that is published now changed.
        const after = (await canvasesOf(copy)).get(`canvases/${OTHER}`) ?? ''
        expect(after).not.toEqual(before)
        expect(after).toContain(SECOND)
        expect(await storeText(copy)).not.toContain(SECRET)
    }, 240_000)

    test('a private card in an unignored canvas of a technical update is held, not carried by the technical line', async () => {
        await using stores = await makeMemoryStores()
        const nodes = [
            { id: 'f', type: 'file', file: SECOND, ...box },
            { id: 't', type: 'text', text: SECRET, ...box, y: 200 }
        ]
        const { copy, center } = await unignoredWithSecret(stores, OTHER, nodes)
        await center.check()
        const { queue } = center.state
        expect(queue?.technicalUpdates).not.toContain(OTHER)
        expect(queue?.movedEdited).toEqual([OTHER])
        expect(center.state.choices.holdTechnical).toBe(false)
        expect(changedRow(center, OTHER)?.ticked).toBe(false)
        await center.publish()
        expect(await storeText(copy)).not.toContain(SECRET)
    }, 240_000)
})
