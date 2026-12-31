import { describe, expect, test } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    ageVault,
    sealHead,
    makeMemoryStores,
    pastTestRacyMargin,
    withTestRacyMargin
} from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import {
    configurationChangeText,
    denyEntryOf,
    folderMenuTitle,
    foldersOf,
    rowFolderTitle,
    sortedForView
} from './center.ts'
import type { FileTree } from './fact-index.ts'
import {
    NOTE,
    SECOND,
    deployEnd,
    fakeDeploy,
    git,
    live,
    quietCheckDone,
    renameNote,
    setUp,
    treeOf,
    usingDisk
} from './center-test-setup.ts'
import type { DiskUse, Setup } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the edits of the guards, the settings
// of the content store, and the folders of a right click. It runs the operations of the logic on a
// device with the content store in memory (`makeMemoryStores()`, issue 247): a copy of the fixture
// vault, a copy of the content store and an attachment storage made for the test. The set-up is in
// `center-test-setup.ts`.

describe('the change line of the configuration names the name patterns (R175)', () => {
    test('a note type that joined or left the excluded note types is named, and the line never says none for it', () => {
        const folders = {
            denyListAdded: [],
            denyListRemoved: [],
            namePatternsAdded: [],
            namePatternsRemoved: [],
            excludedNoteTypesAdded: ['herbs'],
            excludedNoteTypesRemoved: ['movies'],
            noindexAdded: [],
            noindexRemoved: []
        }
        const text = configurationChangeText(folders)
        expect(text).toContain(
            '"herbs" joined the excluded note types; "movies" left the excluded note types'
        )
        expect(text).not.toContain(': none')
        expect(
            configurationChangeText({
                ...folders,
                excludedNoteTypesAdded: [],
                excludedNoteTypesRemoved: []
            })
        ).toContain(': none')
    })

    test('a pattern that joined or left is named, and the line never says none for it', () => {
        const folders = {
            denyListAdded: [],
            denyListRemoved: [],
            namePatternsAdded: ['Zed'],
            excludedNoteTypesAdded: [],
            namePatternsRemoved: ['Draft'],
            excludedNoteTypesRemoved: [],
            noindexAdded: [],
            noindexRemoved: []
        }
        const text = configurationChangeText(folders)
        expect(text).toContain(
            '"Zed" joined the name patterns; "Draft" left the name patterns'.replace('; ', '; ')
        )
        expect(text).not.toContain(': none')
        expect(
            configurationChangeText({ ...folders, namePatternsAdded: [], namePatternsRemoved: [] })
        ).toContain(': none')
    })
})

describe('the counts of the card of the note types (R176)', () => {
    /** The types of the last check and their counts, after the card asked for the types of the new notes. */
    async function countsOf(excluding: boolean): Promise<string[]> {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        if (excluding) {
            // A list that is not empty: the check asks the types of every note.
            await center.reviewOrChangeSetting({ action: 'type', path: 'vanished' })
            expect(center.state.error).toBeUndefined()
        }
        await center.check()
        await center.askNoteTypes(
            (center.state.queue?.new ?? []).filter((path) => !path.endsWith('.canvas'))
        )
        return center.noteTypeCounts().map(({ type, count }) => `${type.name} ${String(count)}`)
    }

    test('are the same whether the list of excluded types is empty or not', async () => {
        const empty = await countsOf(false)
        const listed = await countsOf(true)
        expect(empty.length).toBeGreaterThan(1)
        expect(listed).toEqual(empty)
    }, 240_000)
})

describe('the edits of the guards in the publication center (issue 42)', () => {
    const PEOPLE = '30 People'
    const LOCKED = '90 Locked Shed'
    const GARDEN = '10 Garden'

    test('an edit of an agent shows in the plan of the label, and the publication marks it as shown', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        const outcome = await center.serve({ tool: 'deny', path: PEOPLE })

        const event = (JSON.parse(outcome.output) as { edit: { state: string; id: string } }).edit
        expect(event.state).toBe('applied')
        expect(center.state.edits?.map((one) => one.id)).toEqual([event.id])
        expect(center.plan()?.edits.map((one) => one.id)).toEqual([event.id])
        expect(center.label()).toBe('Publish: 1 edit of the guards')
        expect(center.state.log.map((line) => line.text)).toContain(
            `Agent edit done: deny "${PEOPLE}" (applied)`
        )

        await center.publish()

        expect(center.state.error).toBeUndefined()
        expect(center.state.edits).toEqual([])
        expect(center.label()).toBe('Nothing to publish')
    }, 120_000)

    test('the author rejects a proposal, and it leaves the open proposals', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        await center.serve({ tool: 'allow', path: LOCKED })
        const [proposal] = center.state.queue?.proposals ?? []
        expect(proposal?.state).toBe('proposed')
        if (proposal === undefined) return

        await center.rejectProposal(proposal)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.proposals).toEqual([])
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: allow (rejected)\n\nDevice: garden-shed\nFace: plugin\n'
        )
    }, 120_000)

    test('the author confirms a proposal that takes notes off the site, with the notes that the view showed', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await center.serve({ tool: 'deny', path: GARDEN })
        const [proposal] = center.state.queue?.proposals ?? []
        expect(proposal?.removes).toEqual([NOTE])
        if (proposal === undefined) return

        // The dialog opens with the entries that the edit takes away now.
        const review = await center.reviewProposal(proposal)
        expect(review).toEqual({
            proposal,
            removes: [NOTE],
            affects: [],
            opens: [],
            candidates: 0,
            inside: [],
            linkingCandidates: []
        })
        if (review === undefined) return

        await center.confirmProposal(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.proposals).toEqual([])
        expect(center.state.queue?.toRemove).toEqual([NOTE])
        expect(
            (
                JSON.parse(await Bun.file(join(copy, 'configuration.json')).text()) as {
                    denyList: string[]
                }
            ).denyList
        ).toEqual(['80 Templates', LOCKED, GARDEN])
    }, 120_000)

    test('a confirmation from a dialog that showed other entries stops, and a new dialog shows the entries of now', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        await center.serve({ tool: 'deny', path: GARDEN })
        const [proposal] = center.state.queue?.proposals ?? []
        if (proposal === undefined) throw new Error('no proposal')
        const shown = await center.reviewProposal(proposal)
        expect(shown?.removes).toEqual([NOTE])
        // Another note of the folder goes live after the dialog opened.
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()

        if (shown === undefined) throw new Error('no review')
        await center.confirmProposal(shown)

        expect(center.state.error).toContain('changed since the dialog showed them')
        expect(center.state.queue?.proposals).toEqual([proposal])
        const again = await center.reviewProposal(proposal)
        expect(again?.removes).toEqual([SECOND, NOTE])
        if (again === undefined) throw new Error('no review')
        await center.confirmProposal(again)
        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.toRemove).toEqual([SECOND, NOTE])
    }, 120_000)

    test('the review of a looser proposal gives no entry, and its confirmation makes the folder notes candidates', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.serve({ tool: 'allow', path: LOCKED })
        const [proposal] = center.state.queue?.proposals ?? []
        if (proposal === undefined) throw new Error('no proposal')

        const review = await center.reviewProposal(proposal)
        expect(review).toMatchObject({ proposal, removes: [], affects: [], opens: [] })
        expect(review?.candidates).toBeGreaterThan(0)
        if (review === undefined) return
        await center.confirmProposal(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue?.new.some((path) => path.startsWith(`${LOCKED}/`))).toBe(true)
    }, 120_000)
})

describe('the settings of the content store in the publication center (R114)', () => {
    const LOCKED = '90 Locked Shed'
    const GARDEN = '10 Garden'

    test('a check shows the deny list, the noindex folders and the ignored paths', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)

        await center.check()

        expect(center.state.settings).toEqual({
            denyList: ['80 Templates', LOCKED],
            noindexFolders: [],
            ignoredPaths: [],
            homeTopics: [],
            namePatterns: [],
            excludedNoteTypes: [],
            thirdPartyNoteTypes: [],
            allRightsReservedNoteTypes: [],
            privateProperties: ['lent_to', 'pledged_via']
        })
    }, 120_000)

    // R153: the topics of the home page, an ordered list of tags, saved as the
    // noindex folders are: an edit of the store from the face plugin, in one
    // commit that is pushed, live with the next deploy.
    test('the author adds topics of the home page, orders them and removes one, each in one commit, as a noindex folder', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        await center.check()

        await center.changeHomeTopic('topic', 'garden/compost')
        await center.changeHomeTopic('topic', 'Pond')
        await center.changeHomeTopic('topic', 'reading')
        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.homeTopics).toEqual(['garden/compost', 'Pond', 'reading'])
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: topic (applied)\n\nDevice: garden-shed\nFace: plugin\n'
        )
        expect(center.state.log.map((line) => line.text)).toContain(
            'Settings done: topic "reading" (applied)'
        )

        // Down for the first one is up for the next one.
        await center.changeHomeTopic('raise', 'Pond')
        await center.changeHomeTopic('raise', 'reading')
        expect(center.state.settings?.homeTopics).toEqual(['Pond', 'reading', 'garden/compost'])
        await center.changeHomeTopic('untopic', 'Pond')
        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.homeTopics).toEqual(['reading', 'garden/compost'])
        expect(
            JSON.parse(await readFile(join(copy, 'configuration.json'), 'utf8')) as unknown
        ).toEqual({
            denyList: ['80 Templates', LOCKED],
            homeTopics: ['reading', 'garden/compost']
        })
        // A change of the topics publishes nothing: the label shows only its events.
        expect(center.label()).toBe('Publish: 6 edits of the guards')
    }, 120_000)

    test('a text that is no tag, or a tag that the topics hold already, changes nothing, and the error says why in plain words', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        await center.changeHomeTopic('topic', 'pond')

        await center.changeHomeTopic('topic', '#garden')
        expect(center.state.error).toContain(
            '"#garden" is not a tag. Write a tag as the vault writes it, without "#"'
        )
        await center.changeHomeTopic('topic', 'Pond')
        expect(center.state.error).toContain('"Pond" is already in the home topics')
        await center.changeHomeTopic('raise', 'pond')
        expect(center.state.error).toContain('"pond" is already the first of the home topics')
        expect(center.state.settings?.homeTopics).toEqual(['pond'])
    }, 120_000)

    // R218, issue 6: the private properties. A file with no list has the list of the start.
    test('the author hides a property and shows it again, each in one commit, and the last one leaves an empty list', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        await center.check()
        const listOfFile = async (): Promise<unknown> =>
            (
                JSON.parse(await readFile(join(copy, 'configuration.json'), 'utf8')) as {
                    privateProperties?: unknown
                }
            ).privateProperties
        expect(await listOfFile()).toBeUndefined()

        await center.hideProperty('Shelf mark')
        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.privateProperties).toEqual([
            'lent_to',
            'pledged_via',
            'Shelf mark'
        ])
        expect(await listOfFile()).toEqual(['lent_to', 'pledged_via', 'Shelf mark'])
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: hide (applied)\n\nDevice: garden-shed\nFace: plugin\n'
        )
        expect(center.state.log.map((line) => line.text)).toContain(
            'Settings done: hide "Shelf mark" (applied)'
        )

        for (const [name, left] of [
            ['lent_to', ['pledged_via', 'Shelf mark']],
            ['Shelf mark', ['pledged_via']],
            ['pledged_via', []]
        ] as const) {
            const review = await center.reviewSetting({ action: 'show', path: name })
            if (review === undefined) throw new Error(center.state.error)
            // The dialog shows this review: nothing changed yet.
            expect(center.state.settings?.privateProperties).toContain(name)
            expect([review.removes, review.affects]).toEqual([[], []])
            await center.changeSetting(review)
            expect(center.state.error).toBeUndefined()
            expect(center.state.settings?.privateProperties).toEqual([...left])
            expect(await listOfFile()).toEqual([...left])
        }
        expect(center.label()).toBe('Publish: 4 edits of the guards')
    }, 120_000)

    test('after a change of the hidden properties alone, Publish deploys the site with it', async () => {
        await using stores = await makeMemoryStores()
        const fake = fakeDeploy(live)
        const { center, copy } = await setUp(stores, true, fake.deploy)
        await center.check()
        await center.hideProperty('Shelf mark')
        // The change itself starts no deploy.
        expect(fake.runs).toEqual([])
        expect(center.label()).toBe('Publish: 1 edit of the guards')

        await center.publish()
        await deployEnd(center)

        expect(center.state.error).toBeUndefined()
        expect(fake.runs).toEqual([{ push: 'ok', takedown: false }])
        expect(center.label()).toBe('Nothing to publish')
        expect(
            JSON.parse(await readFile(join(copy, 'configuration.json'), 'utf8')) as unknown
        ).toHaveProperty('privateProperties', ['lent_to', 'pledged_via', 'Shelf mark'])
    }, 120_000)

    test('a property that the site needs, or that is hidden already, changes nothing, and the error says why', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        await center.check()
        const head = await git('-C', copy, 'rev-parse', 'HEAD')

        await center.hideProperty('Tags')
        expect(center.state.error).toContain(
            'the site needs the property "Tags", so it cannot be hidden'
        )
        await center.hideProperty('LENT_TO')
        expect(center.state.error).toContain('"LENT_TO" is already in the private properties')
        expect(center.state.settings?.privateProperties).toEqual(['lent_to', 'pledged_via'])
        expect(await git('-C', copy, 'rev-parse', 'HEAD')).toBe(head)
    }, 120_000)

    test('the author adds a noindex folder and removes it, each in one commit, and the view shows the lists of now', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        await center.check()

        const review = await center.reviewSetting({ action: 'noindex', path: GARDEN })
        expect(review).toEqual({
            action: 'noindex',
            path: GARDEN,
            removes: [],
            affects: [],
            opens: [],
            candidates: 0,
            inside: [],
            linkingCandidates: []
        })
        if (review === undefined) return
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.noindexFolders).toEqual([GARDEN])
        expect(await git('-C', copy, 'log', '-1', '--format=%B')).toContain(
            'Edit: noindex (applied)\n\nDevice: garden-shed\nFace: plugin\n'
        )
        expect(center.state.log.map((line) => line.text)).toContain(
            `Settings done: noindex "${GARDEN}" (applied)`
        )
        // A noindex publishes nothing: the label shows only its event.
        expect(center.label()).toBe('Publish: 1 edit of the guards')

        const back = await center.reviewSetting({ action: 'index', path: GARDEN })
        if (back === undefined) throw new Error('no review')
        await center.changeSetting(back)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.noindexFolders).toEqual([])
    }, 120_000)

    test('a deny of the author names the published notes that leave before the confirmation', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()

        const review = await center.reviewSetting({ action: 'deny', path: GARDEN })
        expect(review).toMatchObject({ removes: [NOTE], affects: [] })
        if (review === undefined) return
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.denyList).toEqual(['80 Templates', LOCKED, GARDEN])
        expect(center.state.queue?.proposals).toEqual([])
        // The next publication removes the note (rule 4).
        expect(center.state.queue?.toRemove).toEqual([NOTE])
    }, 120_000)

    test('a review that the edit refuses gives no dialog, and the error says why', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(await center.reviewSetting({ action: 'deny', path: LOCKED })).toBeUndefined()
        expect(center.state.error).toContain('already in the deny list')
    }, 120_000)

    test('an agent marks a folder noindex at once, and its index waits for the author', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)

        const added = await center.serve({ tool: 'noindex', path: GARDEN })
        const removed = await center.serve({ tool: 'index', path: GARDEN })

        const stateOf = (output: string) =>
            (JSON.parse(output) as { edit: { state: string } }).edit.state
        expect(stateOf(added.output)).toBe('applied')
        expect(stateOf(removed.output)).toBe('proposed')
        expect(center.state.settings?.noindexFolders).toEqual([GARDEN])
        expect(center.state.queue?.proposals.map((one) => one.action)).toEqual(['index'])
    }, 120_000)

    // A check that stops before it reads the configuration (issue 151) still
    // shows the settings, read as the guards read them.
    test('a check that stops before it reads the configuration still shows the settings', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        // A run journal that cannot be read: a check settles a run that
        // stopped halfway first (issue 224), and this journal stops it.
        await mkdir(join(copy, '.git', 'vault-publish'), { recursive: true })
        await writeFile(join(copy, '.git', 'vault-publish', 'journal.json'), '{"step":"write"}\n')

        await center.check()

        expect(center.state.error).toContain('the run journal of this device cannot be read')
        expect(center.state.settings).toEqual({
            denyList: ['80 Templates', LOCKED],
            noindexFolders: [],
            ignoredPaths: [],
            homeTopics: [],
            namePatterns: [],
            excludedNoteTypes: [],
            thirdPartyNoteTypes: [],
            allRightsReservedNoteTypes: [],
            privateProperties: ['lent_to', 'pledged_via']
        })
    }, 120_000)

    test('a check that a near name of a deny list entry stops still shows the settings, and the author corrects it', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        const configuration = join(copy, 'configuration.json')
        const { denyList } = JSON.parse(await readFile(configuration, 'utf8')) as {
            denyList: string[]
        }
        // Another letter case of a folder of the vault (GATE-38, issue 266).
        await writeFile(configuration, JSON.stringify({ denyList: [...denyList, '10 garden'] }))
        await git(
            '-C',
            copy,
            'commit',
            '--quiet',
            '--all',
            '--message',
            'A change of another device'
        )
        await sealHead(copy)
        await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')

        await center.check()

        expect(center.state.error).toContain('10 garden')
        expect(center.state.settings?.denyList).toEqual([...denyList, '10 garden'])
        const review = await center.reviewSetting({ action: 'allow', path: '10 garden' })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)
        // With no lists before the change, the quiet check makes them (issue 232, S4).
        await quietCheckDone(center)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.denyList).toEqual(denyList)
        expect(center.state.queue).toBeDefined()
    }, 120_000)

    test('a deny list entry whose folder left the vault stops no check, and the center says nothing (issue 266)', async () => {
        await using stores = await makeMemoryStores()
        const { center, copy } = await setUp(stores)
        const configuration = join(copy, 'configuration.json')
        const { denyList } = JSON.parse(await readFile(configuration, 'utf8')) as {
            denyList: string[]
        }
        await writeFile(configuration, JSON.stringify({ denyList: [...denyList, 'Gone'] }))
        await git(
            '-C',
            copy,
            'commit',
            '--quiet',
            '--all',
            '--message',
            'A change of another device'
        )
        await sealHead(copy)
        await git('-C', copy, 'push', '--quiet', 'origin', 'HEAD:main')

        await center.check()

        expect(center.state.error).toBeUndefined()
        expect(center.state.queue).toBeDefined()
        expect(center.state.settings?.denyList).toEqual([...denyList, 'Gone'])
        expect(center.state.log.some((line) => line.text.includes('Gone'))).toBe(false)
    }, 120_000)
})

describe('a change of the settings with no scan of the vault (issue 220)', () => {
    const LOCKED = '90 Locked Shed'
    const GARDEN = '10 Garden'
    const ORCHARD = '60 Orchard'
    const ROWS = 12
    const TREES = 100
    const two = (count: number): string => String(count).padStart(2, '0')
    const rowOf = (row: number): string => `${ORCHARD}/Row ${two(row)}`
    const nameOf = (row: number, tree: number): string =>
        `Tree ${two(row)}-${String(tree).padStart(3, '0')}`
    const treeAt = (row: number, tree: number): string => `${rowOf(row)}/${nameOf(row, tree)}.md`

    /** Plants the invented notes of a large vault: ROWS folders of TREES notes, each linked to the next one. */
    async function plant(vault: string): Promise<void> {
        for (let row = 1; row <= ROWS; row += 1) {
            await mkdir(join(vault, rowOf(row)), { recursive: true })
            for (let tree = 1; tree <= TREES; tree += 1) {
                await writeFile(
                    join(vault, treeAt(row, tree)),
                    `---\ntitle: ${nameOf(row, tree)}\n---\nAn invented tree of row ${two(row)}, next to [[${nameOf(row, tree + 1)}]].\n`
                )
            }
        }
    }

    /** Past the margin of a racy time (R121): every file gets a file record, and the check fills the index of facts. */
    async function agedCheck({
        vault,
        center,
        device
    }: Pick<Setup, 'vault' | 'center' | 'device'>): Promise<void> {
        await ageVault(vault)
        await pastTestRacyMargin(device())
        await center.check()
    }

    /** How many reads, stats and listings the vault asked of the disk. */
    const countsOf = (use: DiskUse) => ({
        reads: use.reads.length,
        stats: use.stats.length,
        lists: use.lists.length
    })

    test('on a large invented vault, a deny and an allow read, stat and list no file of the vault but the notes that come back, and the lists follow the change', async () => {
        await using stores = await makeMemoryStores()
        const use: DiskUse = { reads: [], stats: [], lists: [] }
        const tree: { now?: FileTree } = {}
        const setup = await setUp(
            stores,
            true,
            undefined,
            undefined,
            // The short margin of a racy time of a test: the wait is short.
            (device) => ({ ...withTestRacyMargin(device), vault: usingDisk(device.vault, use) }),
            {
                files: {
                    stat: (path) => tree.now?.stat(path),
                    list: (folder) => tree.now?.list(folder)
                }
            }
        )
        const { vault, center } = setup
        await plant(vault)
        await center.check()
        const published = [treeAt(1, 1), treeAt(1, 2)]
        for (const path of published) {
            center.choose((queue, choices) => toggleRow(queue, choices, path))
        }
        await center.publish()
        await agedCheck(setup)
        tree.now = await treeOf(vault)
        const clear = (): void => {
            for (const list of [use.reads, use.stats, use.lists]) {
                list.length = 0
            }
        }
        clear()

        // Only the published notes that the folder holds are read, by the
        // review and by the change: the entries that leave are the ones of
        // the vault of now (rule 4).
        const deny = await center.reviewSetting({ action: 'deny', path: rowOf(1) })
        expect(deny).toMatchObject({ removes: published, affects: [] })
        if (deny === undefined) throw new Error(center.state.error)
        await center.changeSetting(deny)

        expect(center.state.error).toBeUndefined()
        expect([...use.reads].sort()).toEqual([...published, ...published].sort())
        expect({ stats: use.stats.length, lists: use.lists.length }).toEqual({
            stats: 0,
            lists: 0
        })
        expect(center.state.settings?.denyList).toEqual(['80 Templates', LOCKED, rowOf(1)])
        expect(center.state.queue?.toRemove).toEqual(published)
        expect(center.state.queue?.new.some((path) => path.startsWith(`${rowOf(1)}/`))).toBe(false)

        // The folder comes back: its notes come from the index of facts. Only
        // the notes that join the new notes are read, after the push, for the
        // properties that the build cannot read (issue 224).
        clear()
        const allow = await center.reviewSetting({ action: 'allow', path: rowOf(1) })
        expect(allow).toMatchObject({ inside: published, opens: [] })
        if (allow === undefined) throw new Error(center.state.error)
        expect(countsOf(use)).toEqual({ reads: 0, stats: 0, lists: 0 })
        await center.changeSetting(allow)

        expect(center.state.error).toBeUndefined()
        const joined = center.state.queue?.new.filter((path) => path.startsWith(`${rowOf(1)}/`))
        expect(joined).toHaveLength(TREES - published.length)
        expect([...use.reads].sort()).toEqual([...(joined ?? [])].sort())
        expect({ stats: use.stats.length, lists: use.lists.length }).toEqual({
            stats: 0,
            lists: 0
        })
        expect(center.state.queue?.toRemove).toEqual([])

        // A folder that no check read: only its own files are read.
        clear()
        const opened = await center.reviewSetting({ action: 'allow', path: LOCKED })
        if (opened === undefined) throw new Error(center.state.error)
        await center.changeSetting(opened)

        expect(center.state.error).toBeUndefined()
        expect(use.reads.length).toBeGreaterThan(0)
        expect(use.reads.filter((path) => !path.startsWith(`${LOCKED}/`))).toEqual([])
        expect({ stats: use.stats.length, lists: use.lists.length }).toEqual({
            stats: 0,
            lists: 0
        })
        expect(center.state.queue?.new.some((path) => path.startsWith(`${LOCKED}/`))).toBe(true)
    }, 180_000)

    test('the review of an allow names what the folder opens from the facts of the index, with one set of records for every note (issue 250)', async () => {
        await using stores = await makeMemoryStores()
        const use: DiskUse = { reads: [], stats: [], lists: [] }
        const tree: { now?: FileTree } = {}
        const setup = await setUp(
            stores,
            true,
            undefined,
            undefined,
            (device) => ({ ...withTestRacyMargin(device), vault: usingDisk(device.vault, use) }),
            {
                files: {
                    stat: (path) => tree.now?.stat(path),
                    list: (folder) => tree.now?.list(folder)
                }
            }
        )
        const { vault, center } = setup
        await plant(vault)
        // A published note and a candidate outside the folder, both linking to a file of it.
        const shed = `${ORCHARD}/Shed.md`
        const gate = `${ORCHARD}/Gate.md`
        await writeFile(join(vault, rowOf(1), 'Ledger.txt'), 'An invented ledger\n')
        await writeFile(join(vault, shed), '# Shed\n\nThe ledger: [[Ledger.txt]]\n')
        await writeFile(join(vault, gate), '# Gate\n\nThe ledger: [[Ledger.txt]]\n')
        await center.check()
        const published = [treeAt(1, 1), treeAt(1, 2)]
        for (const path of [...published, shed]) {
            center.choose((queue, choices) => toggleRow(queue, choices, path))
        }
        await center.publish()
        await agedCheck(setup)
        tree.now = await treeOf(vault)
        const deny = await center.reviewSetting({ action: 'deny', path: rowOf(1) })
        expect(deny).toMatchObject({ removes: published, affects: [shed] })
        if (deny === undefined) throw new Error(center.state.error)
        await center.changeSetting(deny)
        expect(center.state.error).toBeUndefined()
        use.reads.length = 0

        const allow = await center.reviewSetting({ action: 'allow', path: rowOf(1) })

        expect(allow).toMatchObject({ inside: published, opens: [shed], linkingCandidates: [gate] })
        // Every note, the more than a thousand candidates too, comes from the index: none is read.
        expect(center.state.queue?.new.length).toBeGreaterThan(1_000)
        expect(use.reads).toEqual([])
    }, 180_000)

    test('the lists follow the change at once, with no check of the vault after it', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const checks = (): number =>
            center.state.log.filter((line) => line.text.startsWith('Check started')).length
        const before = checks()

        const review = await center.reviewSetting({ action: 'deny', path: GARDEN })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(checks()).toBe(before)
        expect(center.state.queue?.toRemove).toEqual([NOTE])
        expect(center.state.queue?.new.some((path) => path.startsWith(`${GARDEN}/`))).toBe(false)
    }, 120_000)

    test('the notes of the entries that a deny covers are read from the disk: an edit whose event Obsidian dropped counts (rule 4)', async () => {
        await using stores = await makeMemoryStores()
        const setup = await setUp(stores, true, undefined, undefined, withTestRacyMargin)
        const { vault, center } = setup
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        center.choose((queue, choices) => toggleRow(queue, choices, SECOND))
        await center.publish()
        await agedCheck(setup)
        // Obsidian drops the event of the edit: the index still has the note without the property.
        const text = await Bun.file(join(vault, SECOND)).text()
        await writeFile(join(vault, SECOND), text.replace('---\n', '---\npublish_ignore: true\n'))

        const review = await center.reviewSetting({ action: 'deny', path: GARDEN })

        // The ignore property takes the note away already: the deny takes the other one.
        expect(review).toMatchObject({ removes: [NOTE], affects: [] })
    }, 120_000)

    test('a published note that a rename moved into the folder leaves with the deny (rule 4)', async () => {
        await using stores = await makeMemoryStores()
        const { vault, center } = await setUp(stores)
        await center.check()
        center.choose((queue, choices) => toggleRow(queue, choices, NOTE))
        await center.publish()
        const moved = '20 Library/Frost dates explained.md'
        await renameNote(vault, center, NOTE, moved)

        const review = await center.reviewSetting({ action: 'deny', path: '20 Library' })
        expect(review).toMatchObject({ removes: [NOTE], affects: [] })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        // The entry leaves from its path in the content store.
        expect(center.state.queue?.toRemove).toEqual([NOTE])
    }, 120_000)
})

describe('never publish a folder with a right click (issue 207)', () => {
    const LOCKED = '90 Locked Shed'
    const GARDEN = '10 Garden'
    const HERB_BED = '10 Garden/Herb bed'
    const MINT = '10 Garden/Herb bed/Mint.md'

    test('the folders of a path, from its own folder to the top, and the deny list entry that covers a folder', () => {
        expect(foldersOf(MINT)).toEqual([HERB_BED, GARDEN])
        expect(foldersOf('At the top.md')).toEqual([])
        expect(denyEntryOf(HERB_BED, [LOCKED, GARDEN])).toBe(GARDEN)
        expect(denyEntryOf(GARDEN, [LOCKED, GARDEN])).toBe(GARDEN)
        // A folder whose name starts with the name of an entry is not inside it.
        expect(denyEntryOf('10 Garden shed', [GARDEN])).toBeUndefined()
    })

    test('a row offers the folder of its note and each parent, but none that the deny list covers', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(center.denyChoices(MINT)).toEqual([
            { action: 'deny', folder: HERB_BED, enabled: true },
            { action: 'deny', folder: GARDEN, enabled: true }
        ])
        expect(center.denyChoices('90 Locked Shed/Attachments/Key.md')).toEqual([])
        expect(center.denyChoices('At the top.md')).toEqual([])
    }, 120_000)

    test('from a row of New, the deny of a parent folder opens its review, and after the confirmation its notes leave New', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()
        expect(center.state.queue?.new).toContain(MINT)
        const choice = center.denyChoices(MINT).find((one) => one.folder === GARDEN)
        if (choice === undefined) throw new Error('no choice of the folder')

        const review = await center.reviewFolder(choice)
        expect(review).toMatchObject({ action: 'deny', path: GARDEN, removes: [], affects: [] })
        if (review === undefined) return
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.denyList).toEqual(['80 Templates', LOCKED, GARDEN])
        expect(center.state.queue?.new.some((path) => path.startsWith(`${GARDEN}/`))).toBe(false)
        expect(center.denyChoices(MINT)).toEqual([])
    }, 120_000)

    test('the file explorer offers a deny for a folder, an allow for an entry, and nothing inside an entry', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(center.folderChoice(GARDEN)).toEqual({
            action: 'deny',
            folder: GARDEN,
            enabled: true
        })
        expect(center.folderChoice(LOCKED)).toEqual({
            action: 'allow',
            folder: LOCKED,
            enabled: true
        })
        expect(center.folderChoice(`${LOCKED}/Attachments`)).toBeUndefined()
        expect(center.folderChoice('')).toBeUndefined()
        expect(center.folderChoice('/')).toBeUndefined()

        expect(folderMenuTitle({ action: 'deny', folder: GARDEN, enabled: true })).toBe(
            'Never publish this folder…'
        )
        expect(folderMenuTitle({ action: 'allow', folder: LOCKED, enabled: true })).toBe(
            'Publish this folder again…'
        )
        const review = await center.reviewFolder({ action: 'allow', folder: LOCKED, enabled: true })
        expect(review).toMatchObject({ action: 'allow', path: LOCKED })
    }, 120_000)

    test('no action while another activity runs, as the buttons of the settings', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        const running = center.check()
        expect(center.state.activity).toBe('checking')
        expect(center.denyChoices(MINT).map((one) => one.enabled)).toEqual([false, false])
        expect(center.folderChoice(LOCKED)?.enabled).toBe(false)
        expect(await center.reviewFolder({ action: 'deny', folder: GARDEN, enabled: true })).toBe(
            undefined
        )
        expect(center.state.error).toContain('refused')
        await running
    }, 120_000)

    test('before a check, a choice reads the settings first and refuses a folder that the deny list covers', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)

        expect(center.state.settings).toBeUndefined()
        expect(
            await center.reviewFolder({
                action: 'deny',
                folder: `${LOCKED}/Attachments`,
                enabled: true
            })
        ).toBeUndefined()
        expect(center.state.error).toContain(`"${LOCKED}"`)
        expect(center.state.settings?.denyList).toEqual(['80 Templates', LOCKED])

        const review = await center.reviewFolder({ action: 'deny', folder: GARDEN, enabled: true })
        expect(review).toMatchObject({ action: 'deny', path: GARDEN })
    }, 120_000)

    test('the items of a row and the button of the folder filter (issue 207)', async () => {
        await using stores = await makeMemoryStores()
        const { center } = await setUp(stores)
        await center.check()

        expect(center.denyChoices(MINT).map(rowFolderTitle)).toEqual([
            `Never publish the folder ⁨${HERB_BED}⁩…`,
            `Never publish the folder ⁨${GARDEN}⁩…`
        ])
        const folders = new Set([GARDEN, HERB_BED, LOCKED, `${LOCKED}/Attachments`])
        const isFolder = (path: string): boolean => folders.has(path)
        expect(center.filterChoice(` ${GARDEN}/ `, isFolder)).toEqual({
            action: 'deny',
            folder: GARDEN,
            enabled: true
        })
        // No button for a folder that the deny list covers, a folder that the vault does not have, or no folder.
        expect(center.filterChoice(LOCKED, isFolder)).toBeUndefined()
        expect(center.filterChoice(`${LOCKED}/Attachments`, isFolder)).toBeUndefined()
        expect(center.filterChoice('10 Gard', isFolder)).toBeUndefined()
        expect(center.filterChoice('', isFolder)).toBeUndefined()
    }, 120_000)

    test('the lists of the settings show sorted by path, in the order of the language, and stable', () => {
        expect(
            sortedForView([
                'b/Zeta',
                '20 Library/20.10 Maps',
                'a',
                'Éclair',
                '20 Library/20.02 Recipes',
                'B'
            ])
        ).toEqual([
            '20 Library/20.02 Recipes',
            '20 Library/20.10 Maps',
            'a',
            'B',
            'b/Zeta',
            'Éclair'
        ])
        // The list of the configuration keeps its order (rule 8 of the edits).
        const list = ['b', 'a']
        sortedForView(list)
        expect(list).toEqual(['b', 'a'])
    })
})

describe('the line of a change of the configuration (R117)', () => {
    test('names the folders that left or joined each list, or says to read the deny list', () => {
        expect(
            configurationChangeText({
                denyListAdded: ['Private'],
                denyListRemoved: [],
                namePatternsAdded: [],
                excludedNoteTypesAdded: [],
                namePatternsRemoved: [],
                excludedNoteTypesRemoved: [],
                noindexAdded: ['Mixed', 'Notes'],
                noindexRemoved: ['Old']
            })
        ).toBe(
            'configuration.json changed since the last publication, and not only through the edits of the tool. The net change of the folders since the last publication, the edits of the tool included: "Private" joined the deny list; "Mixed", "Notes" joined the noindex folders; "Old" left the noindex folders'
        )
        expect(configurationChangeText(undefined)).toContain('read the deny list')
    })
})
