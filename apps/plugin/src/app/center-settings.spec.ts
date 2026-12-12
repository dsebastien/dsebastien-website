import { describe, expect, test } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sealHead, makeMemoryStores } from '@dsebastien-website/testing'
import { toggleRow } from '../publishing/center.ts'
import {
    configurationChangeText,
    denyEntryOf,
    folderMenuTitle,
    foldersOf,
    rowFolderTitle,
    sortedForView
} from './center.ts'
import { NOTE, SECOND, git, setUp } from './center-test-setup.ts'

// The controller of the publication center (issue 39, R67): the edits of the guards, the settings
// of the content store, and the folders of a right click. It runs the operations of the logic on a
// device with the content store in memory (`makeMemoryStores()`, issue 247): a copy of the fixture
// vault, a copy of the content store and an attachment storage made for the test. The set-up is in
// `center-test-setup.ts`.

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
            ignoredPaths: []
        })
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
            ignoredPaths: []
        })
    }, 120_000)

    test('a check that a deny list entry with no folder stops still shows the settings, and the author corrects it', async () => {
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

        expect(center.state.error).toContain('Gone')
        expect(center.state.settings?.denyList).toEqual([...denyList, 'Gone'])
        const review = await center.reviewSetting({ action: 'allow', path: 'Gone' })
        if (review === undefined) throw new Error(center.state.error)
        await center.changeSetting(review)

        expect(center.state.error).toBeUndefined()
        expect(center.state.settings?.denyList).toEqual(denyList)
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
                noindexAdded: ['Mixed', 'Notes'],
                noindexRemoved: ['Old']
            })
        ).toBe(
            'configuration.json changed since the last publication, and not only through the edits of the tool. The net change of the folders since the last publication, the edits of the tool included: "Private" joined the deny list; "Mixed", "Notes" joined the noindex folders; "Old" left the noindex folders'
        )
        expect(configurationChangeText(undefined)).toContain('read the deny list')
    })
})
