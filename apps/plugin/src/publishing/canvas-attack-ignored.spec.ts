import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    sealHead,
    type TestStores
} from '@dsebastien-website/testing'
import { parseConfiguration } from './configuration.ts'
import { nodeDevice } from './node/device.ts'
import { ignoredPathsAfterMoves } from './renames.ts'
import type { Device } from './ports.ts'
import { plan, publish } from './tool.ts'

// The attack review of issue 162 (the list of ignored paths, R129), the
// TypeScript side. Invented names only.

setDefaultTimeout(180_000)

const RUN = { time: '2031-05-01T08:00:00Z', device: 'garden-shed', face: 'command-line' } as const
const LATER = { ...RUN, time: '2031-05-02T08:00:00Z' } as const
const SHED = 'Atk/Shed plan.canvas'
const COMPOST = '10 Garden/Compost basics.md'
const IMAGE = 'Attachments/garden-plan.png'
const SECRET = 'Shed secret words'
const base = '"x":0,"y":0,"width":10,"height":10'
const SHED_TEXT = `{"nodes":[{"id":"t","type":"text","text":"${SECRET}",${base}},{"id":"i","type":"file","file":"${IMAGE}",${base}}],"edges":[]}`

async function git(cwd: string, ...args: string[]): Promise<void> {
    const child = Bun.spawn(['git', ...args], {
        cwd,
        env: gitEnvironment(),
        stdout: 'ignore',
        stderr: 'pipe'
    })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
}

async function setUp(
    stores: TestStores,
    boards: Record<string, string> = { [SHED]: SHED_TEXT }
): Promise<{ vault: string; copy: string; device: Device }> {
    const vault = await copyFixtureVault(stores)
    for (const [path, text] of Object.entries(boards)) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), text)
    }
    const copy = await makeContentStoreCopy(stores)
    return {
        vault,
        copy,
        device: nodeDevice({
            vault,
            contentStore: copy,
            attachmentStorage: stores.attachmentStorage
        })
    }
}

/** The author writes the configuration by hand: a sealed commit, pushed. */
async function configure(copy: string, value: unknown): Promise<void> {
    await writeFile(join(copy, 'configuration.json'), JSON.stringify(value))
    await git(copy, 'add', '--', 'configuration.json')
    await git(copy, 'commit', '--quiet', '--message', 'The configuration, by hand')
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

async function filesOf(folder: string): Promise<Map<string, string>> {
    const found = new Map<string, string>()
    for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name)
        const name = path.slice(folder.length + 1).replaceAll('\\', '/')
        if (entry.isFile() && !name.startsWith('.git/')) {
            found.set(name, await readFile(path, 'utf8'))
        }
    }
    return found
}

const DENY = ['80 Templates', '90 Locked Shed']

describe('the list of ignored paths: the order of time', () => {
    test('a run without the confirmation of a forced removal stops and writes nothing', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [SHED, COMPOST] })).id, RUN)
        expect((await filesOf(copy)).has(`canvases/${SHED}`)).toBe(true)
        await configure(copy, { denyList: DENY, ignoredPaths: [SHED] })
        const before = await filesOf(copy)

        let message = ''
        try {
            await publish(device, (await plan(device, { include: [] })).id, LATER)
        } catch (error) {
            message = error instanceof Error ? error.message : ''
        }
        expect(message).not.toBe('')
        expect(await filesOf(copy)).toEqual(before)
    })

    test('the confirmed forced removal takes the canvas, its entry and its image', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [SHED, COMPOST] })).id, RUN)
        await configure(copy, { denyList: DENY, ignoredPaths: [SHED] })

        const planned = await plan(device, { include: [], accept: [SHED] })
        expect(planned.plan.forcedRemove).toEqual([SHED])
        await publish(device, planned.id, LATER)

        const store = await filesOf(copy)
        expect(store.has(`canvases/${SHED}`)).toBe(false)
        for (const [name, text] of store) {
            if (name === 'configuration.json' || name === 'edits.json') {
                continue
            }
            expect(text, name).not.toContain(SECRET)
            expect(text, name).not.toContain('Shed plan')
            expect(text, name).not.toContain('garden-plan')
        }
    })

    test('a canvas taken off the list is not published again by itself', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUp(stores)
        await publish(device, (await plan(device, { include: [SHED, COMPOST] })).id, RUN)
        await configure(copy, { denyList: DENY, ignoredPaths: [SHED] })
        await publish(device, (await plan(device, { include: [], accept: [SHED] })).id, LATER)
        await configure(copy, { denyList: DENY, ignoredPaths: [] })

        const planned = await plan(device, { include: [] })
        expect(JSON.stringify(planned.plan)).not.toContain('Shed plan')
        await publish(device, planned.id, { ...LATER, time: '2031-05-03T08:00:00Z' })
        expect((await filesOf(copy)).has(`canvases/${SHED}`)).toBe(false)
    })

    test('a canvas on the list cannot be selected, by the include list of a plan', async () => {
        await using stores = await makeTestStores()
        const { copy, device } = await setUp(stores)
        await configure(copy, { denyList: DENY, ignoredPaths: [SHED] })
        let message = ''
        try {
            await plan(device, { include: [SHED] })
        } catch (error) {
            message = error instanceof Error ? error.message : ''
        }
        expect(message).toContain('is on the ignored paths of the configuration')
    })

    test('a link to the canvas on the list is treated as a link to a note under a guard', async () => {
        await using stores = await makeTestStores()
        const { vault, copy, device } = await setUp(stores)
        const note = '10 Garden/Linking note.md'
        const lines = (...parts: string[]): string => `${parts.join('\n')}\n`
        await writeFile(
            join(vault, 'Atk/Shed note.md'),
            lines('---', 'publish_ignore: true', '---', 'x')
        )
        await writeFile(
            join(vault, note),
            lines(
                '---',
                'tags: [garden]',
                '---',
                'A [[Atk/Shed plan.canvas]] B [[Atk/Shed note]] C ![[Shed plan.canvas]].'
            )
        )
        await configure(copy, { denyList: DENY, ignoredPaths: [SHED] })
        await publish(device, (await plan(device, { include: [note] })).id, RUN)
        const text = (await filesOf(copy)).get(`notes/${note}`) ?? ''
        // What the tool does for a note under the guard of its property, it does for the canvas.
        expect(text.includes('Atk/Shed note')).toBe(text.includes('Atk/Shed plan.canvas'))
    })
})

describe('the list of ignored paths: what the reader accepts', () => {
    // A key of the file that is not `ignoredPaths` is kept, never read: so a
    // near name reads as "no list" and the canvas is open, though the author
    // believes it is guarded.
    test.each(['IgnoredPaths', 'ignoredpaths', 'ignoredPath', 'ignored_paths', 'ignorePaths'])(
        'the near key "%s" does not read as no list',
        async (key) => {
            await using stores = await makeTestStores()
            const { copy, device } = await setUp(stores)
            await configure(copy, { denyList: DENY, [key]: [SHED] })
            let outcome = 'published'
            try {
                const planned = await plan(device, { include: [SHED] })
                await publish(device, planned.id, RUN)
            } catch {
                outcome = 'stopped'
            }
            expect(outcome).toBe('stopped')
            expect((await filesOf(copy)).has(`canvases/${SHED}`)).toBe(false)
        }
    )

    test('the key absent and the key with an empty list are the same list', () => {
        expect(parseConfiguration('{"denyList":[]}').ignoredPaths).toEqual([])
        expect(parseConfiguration('{"denyList":[],"ignoredPaths":[]}').ignoredPaths).toEqual([])
    })

    test('a list that is not sorted keeps its order, and a text is not a list', () => {
        const list = ['b/B.canvas', 'a/A.canvas']
        const text = JSON.stringify({ denyList: [], ignoredPaths: list })
        expect(parseConfiguration(text).ignoredPaths).toEqual(list)
        expect(() => parseConfiguration('{"denyList":[],"ignoredPaths":3}')).toThrow()
        expect(() => parseConfiguration('{"denyList":[],"ignoredPaths":"a.canvas"}')).toThrow()
    })

    test('the forms of a path that guard nothing stop the reader', () => {
        const forms = [
            './a/A.canvas',
            '../a/A.canvas',
            '/a/A.canvas',
            'a\\A.canvas',
            'a//A.canvas',
            'a/A.canvas/',
            'a/A.canvas ',
            'a/A.canvas.',
            'a/A.CANVAS',
            'a/A',
            '',
            'a/\ud800.canvas'
        ]
        for (const form of forms) {
            expect(
                () => parseConfiguration(JSON.stringify({ denyList: [], ignoredPaths: [form] })),
                JSON.stringify(form)
            ).toThrow()
        }
    })

    test('a list of 100,000 entries is read in a few seconds', () => {
        const list = Array.from({ length: 100_000 }, (_, index) => `Dir ${String(index)}/B.canvas`)
        const started = Date.now()
        parseConfiguration(JSON.stringify({ denyList: [], ignoredPaths: list }))
        const after = ignoredPathsAfterMoves(list, [], () => true)
        expect(after.length).toBe(100_000)
        expect(Date.now() - started).toBeLessThan(5000)
    })
})

describe('the near keys, second look', () => {
    // One edit is refused; a swap of two letters is two edits, and a typo of two letters too.
    test.each([
        'ignoredPaht',
        'ignroedPaths',
        'ignoredPatsh',
        'ignordPath',
        'IgnoredPathss',
        'ignored Paths',
        'ignoredpaths ',
        'IGNOREDPATHS'
    ])('the key "%s" does not read as no list', (key) => {
        let refused = false
        try {
            parseConfiguration(JSON.stringify({ denyList: [], [key]: [SHED] }))
        } catch {
            refused = true
        }
        expect(refused).toBe(true)
    })

    test('the known optional keys are refused when they are near', () => {
        for (const key of [
            'noindexFolder',
            'NoindexFolders',
            'denylist',
            'fingerprintIgnoredProperty'
        ]) {
            expect(
                () => parseConfiguration(JSON.stringify({ denyList: [], [key]: [] })),
                key
            ).toThrow()
        }
        // Decision of the main session (issue 162): every key that the tool
        // does not know stops the run, also `version`.
        expect(() => parseConfiguration('{"denyList":[],"version":1}')).toThrow()
        expect(() => parseConfiguration('{"denyList":[],"ignoredPaths​":[]}')).toThrow()
        // The key `x` is not a key of the tool: it stops the run too.
        expect(() =>
            parseConfiguration('{"denyList":[],"ignoredPaths":[],"x":{"IgnoredPath":1}}')
        ).toThrow()
    })
})
