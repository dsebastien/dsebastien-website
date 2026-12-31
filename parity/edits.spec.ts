import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    FIXTURE_NOTE_TYPES,
    copyFixtureVault,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    sealHead
} from '@dsebastien-website/testing'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import type { EditAction } from '../apps/plugin/src/publishing/edits.ts'
import { outcomeOfPlan } from '../apps/plugin/src/publishing/mcp.ts'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import {
    changeStoreSetting,
    confirmProposal,
    edit,
    guards,
    reviewStoreSetting,
    plan,
    publish,
    status
} from '../apps/plugin/src/publishing/tool.ts'
import { bothSidesAtOnce, buildRustProgram, runRustProgram } from './harness.ts'

// The parity rule for the edits of the guards (issue 42, R69): the same edits
// through the TypeScript and the Rust implementation give the same events, the
// same `edits.json` and `configuration.json`, the same notes in the vault, and
// the same queue, plan and guards after them. A failure here blocks a release.

const DEVICE = 'garden-shed'
const PUBLISHED = '10 Garden/Compost basics.md'
const WRITING = '40 Writing/Reading list.md'
const NEVER = '10 Garden/Wormery.md'
const JOURNALS = join('.obsidian', 'plugins', 'dsebastien-vault-publish', 'renames')

/**
 * The edits, in order: each is applied, proposed or refused the same way by
 * both. A refusal states a part of its reason that both implementations write.
 */
const EDITS: readonly { action: EditAction; path: string; time: string; refused?: string }[] = [
    // A folder with no note on the site: it applies at once.
    { action: 'deny', path: '30 People', time: '2031-04-02T08:00:00Z' },
    // The same folder again: refused.
    {
        action: 'deny',
        path: '30 People',
        time: '2031-04-02T08:01:00Z',
        refused: 'already in the deny list'
    },
    // A folder with a published note: a proposal that names it.
    { action: 'deny', path: '40 Writing', time: '2031-04-02T08:02:00Z' },
    // A looser edit: always a proposal.
    { action: 'allow', path: '90 Locked Shed', time: '2031-04-02T08:03:00Z' },
    // A note that was never published: the property is written at once.
    { action: 'ignore', path: NEVER, time: '2031-04-02T08:04:00Z' },
    // A published note: a proposal.
    { action: 'ignore', path: PUBLISHED, time: '2031-04-02T08:05:00Z' },
    // The removal of the property: always a proposal.
    { action: 'unignore', path: NEVER, time: '2031-04-02T08:06:00Z' },
    // A folder that is not an entry of the deny list: refused.
    {
        action: 'allow',
        path: '10 Garden',
        time: '2031-04-02T08:07:00Z',
        refused: 'is not an entry of the deny list'
    }
]

/**
 * The outcome of an edit for the comparison: the event, or `refused:` and the
 * part of the reason that the step states (else the whole message, which
 * then differs between the two and fails the test).
 */
function refusal(message: string, reason: string | undefined): string {
    return `refused: ${reason !== undefined && message.includes(reason) ? reason : message}`
}

interface Tool {
    publish(include: readonly string[], time: string): Promise<void>
    /** The event as canonical data, or `refused:` and the reason (see `refusal`). */
    edit(action: EditAction, path: string, time: string, reason?: string): Promise<string>
    guards(): Promise<string>
    status(): Promise<string>
    /** The plan of a selection without paths, as canonical data. */
    plan(): Promise<string>
}

let program: string

beforeAll(async () => {
    program = await buildRustProgram()
}, 600_000)

function storageOf(copy: string): string {
    return join(dirname(copy), 'attachment-storage')
}

function typescriptTool(vault: string, copy: string): Tool {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storageOf(copy)
    })
    const runAt = (time: string) => ({ time, device: DEVICE, face: 'command-line' }) as const
    return {
        async publish(include, time) {
            const planned = await plan(device, { include })
            await publish(device, planned.id, runAt(time))
        },
        async edit(action, path, time, reason) {
            try {
                return toCanonicalJson({ edit: await edit(device, { action, path }, runAt(time)) })
            } catch (error) {
                return refusal(error instanceof Error ? error.message : '', reason)
            }
        },
        guards: async () => toCanonicalJson(await guards(device)),
        status: async () => toCanonicalJson(await status(device)),
        plan: async () => toCanonicalJson((await plan(device, { include: [] })).plan)
    }
}

function rustTool(vault: string, copy: string): Tool {
    const places = ['--vault', vault, '--content-store', copy]
    const call = async (
        args: readonly string[]
    ): Promise<{ code: number; out: string; errors: string }> => {
        const result = await runRustProgram(program, [args[0] ?? '', ...places, ...args.slice(1)])
        return {
            code: result.exitCode,
            out: new TextDecoder().decode(result.stdout),
            errors: result.stderr
        }
    }
    return {
        async publish(include, time) {
            const planned = await call(['plan', ...include.flatMap((path) => ['--include', path])])
            expect(planned.code).toBe(0)
            const { id } = JSON.parse(planned.out) as { id: string }
            const published = await call([
                'publish',
                '--attachment-storage',
                storageOf(copy),
                '--no-deploy',
                '--plan',
                id,
                '--time',
                time,
                '--device',
                DEVICE
            ])
            expect(published.code).toBe(0)
        },
        async edit(action, path, time, reason) {
            const result = await call([action, '--path', path, '--time', time, '--device', DEVICE])
            return result.code === 0 ? result.out : refusal(result.errors, reason)
        },
        guards: async () => (await call(['guards'])).out,
        status: async () => (await call(['status'])).out,
        async plan() {
            const planned = await call(['plan'])
            expect(planned.code).toBe(0)
            return toCanonicalJson((JSON.parse(planned.out) as { plan: never }).plan)
        }
    }
}

interface Outcome {
    events: string[]
    guards: string
    status: string
    plan: string
    files: Record<string, string>
}

async function outcomeOf(toolOf: (vault: string, copy: string) => Tool): Promise<Outcome> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    const tool = toolOf(vault, copy)
    await tool.publish([PUBLISHED, WRITING], '2031-04-01T08:00:00Z')
    const events: string[] = []
    for (const { action, path, time, refused } of EDITS) {
        events.push(await tool.edit(action, path, time, refused))
    }
    const text = (path: string): Promise<string> => readFile(path, 'utf8')
    return {
        events,
        guards: await tool.guards(),
        status: await tool.status(),
        plan: await tool.plan(),
        files: {
            'configuration.json': await text(join(copy, 'configuration.json')),
            'edits.json': await text(join(copy, 'edits.json')),
            [NEVER]: await text(join(vault, NEVER)),
            [PUBLISHED]: await text(join(vault, PUBLISHED))
        }
    }
}

describe.concurrent('parity of the edits of the guards', () => {
    test('both implementations write the same events, files, queue, plan and guards', async () => {
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcomeOf(typescriptTool),
            () => outcomeOf(rustTool)
        )

        expect(fromRust).toEqual(fromTypeScript)
        // What the edits did, so that two implementations that agree on a wrong
        // result still fail.
        const states = fromTypeScript.events.map((event) =>
            event.startsWith('refused: ')
                ? event
                : (JSON.parse(event) as { edit: { state: string } }).edit.state
        )
        expect(states).toEqual([
            'applied',
            'refused: already in the deny list',
            'proposed',
            'proposed',
            'applied',
            'proposed',
            'proposed',
            'refused: is not an entry of the deny list'
        ])
        expect(JSON.parse(fromTypeScript.events[2] ?? '')).toMatchObject({
            edit: { removes: [WRITING] }
        })
        expect(fromTypeScript.files['configuration.json']).toBe(
            toCanonicalJson({ denyList: ['80 Templates', '90 Locked Shed', '30 People'] })
        )
        expect(fromTypeScript.files[NEVER]).toContain('publish_ignore: true')
        expect(fromTypeScript.files[PUBLISHED]).not.toContain('publish_ignore')
        const queue = JSON.parse(fromTypeScript.status) as { proposals: unknown[] }
        expect(queue.proposals).toHaveLength(4)
        const planned = JSON.parse(fromTypeScript.plan) as { edits: unknown[] }
        expect(planned.edits).toHaveLength(6)
    }, 300_000)

    test('both count a published note that a rename journal moves under the new guard', async () => {
        const outcome = async (
            toolOf: (vault: string, copy: string) => Tool
        ): Promise<{ event: string; status: string; guards: string }> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await tool.publish([PUBLISHED], '2031-04-01T08:00:00Z')
            // The journal of another device moves the note into the folder,
            // and this device still has the old file.
            const moved = '30 People/Compost basics.md'
            const journal = join(vault, JOURNALS, '00000000000000aa.jsonl')
            await mkdir(dirname(journal), { recursive: true })
            await writeFile(join(vault, moved), await readFile(join(vault, PUBLISHED), 'utf8'))
            await writeFile(
                journal,
                `${JSON.stringify({ from: PUBLISHED, kind: 'note', time: '2031-04-01T09:00:00Z', to: moved })}\n`
            )
            return {
                event: await tool.edit('deny', '30 People', '2031-04-02T08:00:00Z'),
                status: await tool.status(),
                guards: await tool.guards()
            }
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome(typescriptTool),
            () => outcome(rustTool)
        )

        expect(fromRust).toEqual(fromTypeScript)
        expect(JSON.parse(fromTypeScript.event)).toMatchObject({
            edit: { state: 'proposed', removes: [PUBLISHED] }
        })
    }, 300_000)

    test('both apply a deny whose attachment only a note under a guard uses (review round 2, finding 1)', async () => {
        const outcome = async (
            toolOf: (vault: string, copy: string) => Tool
        ): Promise<{ event: string; status: string; guards: string }> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await mkdir(join(vault, 'Pub'), { recursive: true })
            await mkdir(join(vault, 'img'), { recursive: true })
            await writeFile(join(vault, 'Pub', 'p.md'), '# P\n\n![[pic.png]]\n')
            await writeFile(
                join(vault, 'img', 'pic.png'),
                Buffer.from(
                    '89504e470d0a1a0a0000000d49484452000000100000000c080200000000000000',
                    'hex'
                )
            )
            await tool.publish(['Pub/p.md'], '2031-04-01T08:00:00Z')
            // The author adds the ignore property by hand: the entry is a
            // forced removal with the guards of now and with the deny.
            await writeFile(
                join(vault, 'Pub', 'p.md'),
                '---\npublish_ignore: true\n---\n# P\n\n![[pic.png]]\n'
            )
            return {
                event: await tool.edit('deny', 'img', '2031-04-02T08:00:00Z'),
                status: await tool.status(),
                guards: await tool.guards()
            }
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome(typescriptTool),
            () => outcome(rustTool)
        )

        expect(fromRust).toEqual(fromTypeScript)
        const { edit } = JSON.parse(fromTypeScript.event) as {
            edit: { state: string; removes?: unknown; affects?: unknown }
        }
        expect(edit.state).toBe('applied')
        expect(edit.removes).toBeUndefined()
        expect(edit.affects).toBeUndefined()
    }, 300_000)
})

// R114: the edits of the noindex folders. Both implementations apply them
// from the command line, refuse the same ones, and write the same events and
// the same configuration.json and edits.json.
describe.concurrent('parity of the edits of the noindex folders (R114)', () => {
    const NOINDEX_EDITS: readonly {
        action: EditAction
        path: string
        time: string
        refused?: string
    }[] = [
        { action: 'noindex', path: '10 Garden', time: '2031-04-02T08:00:00Z' },
        {
            action: 'noindex',
            path: '10 Garden',
            time: '2031-04-02T08:01:00Z',
            refused: 'already in the noindex folders'
        },
        {
            action: 'noindex',
            path: '10 Garden/Nowhere',
            time: '2031-04-02T08:02:00Z',
            refused: 'is not a folder of the vault'
        },
        { action: 'noindex', path: '40 Writing', time: '2031-04-02T08:03:00Z' },
        {
            action: 'index',
            path: '30 People',
            time: '2031-04-02T08:04:00Z',
            refused: 'is not an entry of the noindex folders'
        },
        { action: 'index', path: '10 Garden', time: '2031-04-02T08:05:00Z' }
    ]

    test('both write the same events, files, queue, plan and guards', async () => {
        const outcome = async (toolOf: (vault: string, copy: string) => Tool): Promise<Outcome> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await tool.publish([PUBLISHED, WRITING], '2031-04-01T08:00:00Z')
            const events: string[] = []
            for (const { action, path, time, refused } of NOINDEX_EDITS) {
                events.push(await tool.edit(action, path, time, refused))
            }
            const text = (path: string): Promise<string> => readFile(path, 'utf8')
            return {
                events,
                guards: await tool.guards(),
                status: await tool.status(),
                plan: await tool.plan(),
                files: {
                    'configuration.json': await text(join(copy, 'configuration.json')),
                    'edits.json': await text(join(copy, 'edits.json'))
                }
            }
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome(typescriptTool),
            () => outcome(rustTool)
        )

        expect(fromRust).toEqual(fromTypeScript)
        const states = fromTypeScript.events.map((event) =>
            event.startsWith('refused: ')
                ? event
                : (JSON.parse(event) as { edit: { state: string } }).edit.state
        )
        expect(states).toEqual([
            'applied',
            'refused: already in the noindex folders',
            'refused: is not a folder of the vault',
            'applied',
            'refused: is not an entry of the noindex folders',
            'applied'
        ])
        expect(fromTypeScript.files['configuration.json']).toBe(
            toCanonicalJson({
                denyList: ['80 Templates', '90 Locked Shed'],
                noindexFolders: ['40 Writing']
            })
        )
        // A change of the noindex folders publishes nothing and takes nothing away.
        const planned = JSON.parse(fromTypeScript.plan) as {
            edits: unknown[]
            forcedRemove: unknown[]
            update: unknown[]
        }
        expect(planned.edits).toHaveLength(3)
        expect(planned.forcedRemove).toEqual([])
        expect(planned.update).toEqual([])
        expect(JSON.parse(fromTypeScript.guards)).toMatchObject({ noindexFolders: ['40 Writing'] })
    }, 300_000)
})

// R153: the edits of the home topics. Both implementations add a tag at the
// end, move one place up and remove it, refuse the same ones, keep the list
// through another edit, and write the same events and the same
// configuration.json and edits.json.
describe.concurrent('parity of the edits of the home topics (R153)', () => {
    const TOPIC_EDITS: readonly {
        action: EditAction
        path: string
        time: string
        refused?: string
    }[] = [
        // A list that the author wrote by hand stays through a deny.
        { action: 'deny', path: '30 People', time: '2031-04-02T08:00:00Z' },
        { action: 'topic', path: 'garden/compost', time: '2031-04-02T08:01:00Z' },
        {
            action: 'topic',
            path: 'Garden/Compost',
            time: '2031-04-02T08:02:00Z',
            refused: 'is already in the home topics'
        },
        {
            action: 'topic',
            path: '#reading',
            time: '2031-04-02T08:03:00Z',
            refused: 'is not a tag'
        },
        { action: 'topic', path: 'café', time: '2031-04-02T08:04:00Z' },
        { action: 'raise', path: 'café', time: '2031-04-02T08:05:00Z' },
        {
            action: 'raise',
            path: 'pond',
            time: '2031-04-02T08:06:00Z',
            refused: 'is already the first of the home topics'
        },
        {
            action: 'untopic',
            path: 'nowhere',
            time: '2031-04-02T08:07:00Z',
            refused: 'is not an entry of the home topics'
        },
        {
            action: 'raise',
            path: 'Café',
            time: '2031-04-02T08:08:00Z',
            refused: 'is not an entry of the home topics'
        },
        { action: 'untopic', path: 'garden/compost', time: '2031-04-02T08:09:00Z' }
    ]

    test('both write the same events, files, queue, plan and guards', async () => {
        const outcome = async (toolOf: (vault: string, copy: string) => Tool): Promise<Outcome> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await tool.publish([PUBLISHED, WRITING], '2031-04-01T08:00:00Z')
            await writeConfiguration(
                copy,
                `{"homeTopics": ["pond"], "denyList": ["80 Templates", "90 Locked Shed"]}`
            )
            const events: string[] = []
            for (const { action, path, time, refused } of TOPIC_EDITS) {
                events.push(await tool.edit(action, path, time, refused))
            }
            const text = (path: string): Promise<string> => readFile(path, 'utf8')
            return {
                events,
                guards: await tool.guards(),
                status: await tool.status(),
                plan: await tool.plan(),
                files: {
                    'configuration.json': await text(join(copy, 'configuration.json')),
                    'edits.json': await text(join(copy, 'edits.json'))
                }
            }
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome(typescriptTool),
            () => outcome(rustTool)
        )

        expect(fromRust).toEqual(fromTypeScript)
        const states = fromTypeScript.events.map((event) =>
            event.startsWith('refused: ')
                ? event
                : (JSON.parse(event) as { edit: { state: string } }).edit.state
        )
        expect(states).toEqual([
            'applied',
            'applied',
            'refused: is already in the home topics',
            'refused: is not a tag',
            'applied',
            'applied',
            'refused: is already the first of the home topics',
            'refused: is not an entry of the home topics',
            'refused: is not an entry of the home topics',
            'applied'
        ])
        expect(fromTypeScript.files['configuration.json']).toBe(
            toCanonicalJson({
                denyList: ['80 Templates', '90 Locked Shed', '30 People'],
                homeTopics: ['pond', 'café']
            })
        )
        // A change of the home topics publishes nothing and takes nothing away.
        const planned = JSON.parse(fromTypeScript.plan) as {
            edits: { action: string; path: string }[]
            forcedRemove: unknown[]
            update: unknown[]
        }
        expect(planned.edits.map((one) => `${one.action} ${one.path}`)).toEqual([
            'deny 30 People',
            'topic garden/compost',
            'topic café',
            'raise café',
            'untopic garden/compost'
        ])
        expect(planned.forcedRemove).toEqual([])
        expect(planned.update).toEqual([])
        expect(JSON.parse(fromTypeScript.guards)).toMatchObject({ homeTopics: ['pond', 'café'] })
    }, 300_000)
})

// R175: the name patterns. Both implementations read the same list, check the
// same edits, and write the same events and configuration.
describe('the edits of the name patterns (R175)', () => {
    const PATTERN_EDITS: readonly {
        action: EditAction
        path: string
        time: string
        refused?: string
    }[] = [
        // A pattern that matches nothing: it applies at once.
        { action: 'pattern', path: 'Nothing *', time: '2031-04-02T08:00:00Z' },
        // A pattern that the list holds already.
        {
            action: 'pattern',
            path: 'Nothing *',
            time: '2031-04-02T08:01:00Z',
            refused: 'is already in the name patterns'
        },
        // A pattern with a folder in it: refused.
        {
            action: 'pattern',
            path: '10 Garden/Compost*',
            time: '2031-04-02T08:02:00Z',
            refused: 'is not a name pattern'
        },
        // A pattern that matches a published note: a proposal that names it.
        { action: 'pattern', path: 'Compost*', time: '2031-04-02T08:03:00Z' },
        {
            action: 'pattern',
            path: 'Compost*',
            time: '2031-04-02T08:04:00Z',
            refused: 'an open proposal'
        },
        // The exact letter case counts: this pattern matches no note.
        { action: 'pattern', path: 'reading list', time: '2031-04-02T08:05:00Z' },
        // A note that was never published: the pattern applies at once.
        { action: 'pattern', path: 'Wormer?', time: '2031-04-02T08:06:00Z' },
        {
            action: 'unpattern',
            path: 'Absent',
            time: '2031-04-02T08:07:00Z',
            refused: 'is not an entry of the name patterns'
        },
        // A removal is always a proposal.
        { action: 'unpattern', path: 'Nothing *', time: '2031-04-02T08:08:00Z' }
    ]

    test('both write the same events, files, queue, plan and guards', async () => {
        const outcome = async (toolOf: (vault: string, copy: string) => Tool): Promise<Outcome> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await tool.publish([PUBLISHED, WRITING], '2031-04-01T08:00:00Z')
            const events: string[] = []
            for (const { action, path, time, refused } of PATTERN_EDITS) {
                events.push(await tool.edit(action, path, time, refused))
            }
            const text = (path: string): Promise<string> => readFile(path, 'utf8')
            return {
                events,
                guards: await tool.guards(),
                status: await tool.status(),
                plan: await tool.plan(),
                files: {
                    'configuration.json': await text(join(copy, 'configuration.json')),
                    'edits.json': await text(join(copy, 'edits.json'))
                }
            }
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome(typescriptTool),
            () => outcome(rustTool)
        )

        expect(fromRust).toEqual(fromTypeScript)
        const states = fromTypeScript.events.map((event) =>
            event.startsWith('refused: ')
                ? event
                : (JSON.parse(event) as { edit: { state: string } }).edit.state
        )
        expect(states).toEqual([
            'applied',
            'refused: is already in the name patterns',
            'refused: is not a name pattern',
            'proposed',
            'refused: an open proposal',
            'applied',
            'applied',
            'refused: is not an entry of the name patterns',
            'proposed'
        ])
        const written = JSON.parse(fromTypeScript.files['configuration.json'] ?? '{}') as {
            namePatterns: string[]
        }
        expect(written.namePatterns).toEqual(['Nothing *', 'reading list', 'Wormer?'])
        // The proposal names the published note that would leave.
        const proposed = JSON.parse(fromTypeScript.events[3] ?? '{}') as {
            edit: { removes: string[] }
        }
        expect(proposed.edit.removes).toEqual([PUBLISHED])
        // The note that a pattern matches is no candidate: it is in no list.
        const queue = JSON.parse(fromTypeScript.status) as { new: string[] }
        expect(queue.new).not.toContain(NEVER)
        expect(JSON.parse(fromTypeScript.guards)).toMatchObject({
            namePatterns: ['Nothing *', 'reading list', 'Wormer?']
        })
    }, 300_000)
    test('a note that a pattern guards and that is not valid UTF-8 stops no run, in both', async () => {
        const outcome = async (
            toolOf: (vault: string, copy: string) => Tool
        ): Promise<string[]> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await tool.publish([PUBLISHED], '2031-04-01T08:00:00Z')
            await writeConfiguration(
                copy,
                `{"denyList": ["80 Templates"], "namePatterns": ["Broken*"]}`
            )
            await mkdir(join(vault, '10 Garden'), { recursive: true })
            await writeFile(
                join(vault, '10 Garden', 'Broken note.md'),
                new Uint8Array([0xff, 0xfe, 0x41])
            )
            return [await tool.status(), await tool.plan()]
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome(typescriptTool),
            () => outcome(rustTool)
        )
        expect(fromRust).toEqual(fromTypeScript)
        expect((JSON.parse(fromTypeScript[0] ?? '{}') as { new: string[] }).new).not.toContain(
            '10 Garden/Broken note.md'
        )
    }, 300_000)
})

async function git(cwd: string, ...args: string[]): Promise<void> {
    const child = Bun.spawn(['git', ...args], { cwd, env: gitEnvironment(), stderr: 'pipe' })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
}

/**
 * Commits and pushes a configuration of the content store, as the tool of
 * another device does: the commit is sealed (R104), so that the test checks
 * the list and not the seal.
 */
async function writeConfiguration(copy: string, text: string): Promise<void> {
    await writeFile(join(copy, 'configuration.json'), text)
    await git(copy, 'commit', '--quiet', '--all', '--message', 'Change the configuration')
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
}

// R176: the edits of the excluded note types. Both implementations add a
// name at the end, refuse the same ones, make an untype a proposal, keep the
// other keys through the edit, and write the same events and the same
// configuration.json and edits.json.
describe.concurrent('parity of the edits of the excluded note types (R176)', () => {
    const TYPE_EDITS: readonly {
        action: EditAction
        path: string
        time: string
        refused?: string
    }[] = [
        { action: 'type', path: 'permanent-notes', time: '2031-04-02T08:00:00Z' },
        { action: 'type', path: 'movies', time: '2031-04-02T08:01:00Z' },
        {
            action: 'type',
            path: 'movies',
            time: '2031-04-02T08:02:00Z',
            refused: 'is already in the excluded note types'
        },
        {
            action: 'type',
            path: 'Permanent notes',
            time: '2031-04-02T08:03:00Z',
            refused: 'is not a note type name'
        },
        {
            action: 'untype',
            path: 'books',
            time: '2031-04-02T08:04:00Z',
            refused: 'is not an entry of the excluded note types'
        },
        { action: 'untype', path: 'movies', time: '2031-04-02T08:05:00Z' },
        {
            action: 'untype',
            path: 'movies',
            time: '2031-04-02T08:06:00Z',
            refused: 'there is already an open proposal to untype'
        }
    ]

    test('both write the same events, files, queue, plan and guards', async () => {
        const outcome = async (toolOf: (vault: string, copy: string) => Tool): Promise<Outcome> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await tool.publish([PUBLISHED, WRITING], '2031-04-01T08:00:00Z')
            await writeConfiguration(
                copy,
                `{"noindexFolders": ["40 Writing"], "denyList": ["80 Templates", "90 Locked Shed"]}`
            )
            const events: string[] = []
            for (const { action, path, time, refused } of TYPE_EDITS) {
                events.push(await tool.edit(action, path, time, refused))
            }
            const text = (path: string): Promise<string> => readFile(path, 'utf8')
            return {
                events,
                guards: await tool.guards(),
                status: await tool.status(),
                plan: await tool.plan(),
                files: {
                    'configuration.json': await text(join(copy, 'configuration.json')),
                    'edits.json': await text(join(copy, 'edits.json'))
                }
            }
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome(typescriptTool),
            () => outcome(rustTool)
        )

        expect(fromRust).toEqual(fromTypeScript)
        const states = fromTypeScript.events.map((event) =>
            event.startsWith('refused: ')
                ? event
                : (JSON.parse(event) as { edit: { state: string } }).edit.state
        )
        expect(states).toEqual([
            'applied',
            'applied',
            'refused: is already in the excluded note types',
            'refused: is not a note type name',
            'refused: is not an entry of the excluded note types',
            'proposed',
            'refused: there is already an open proposal to untype'
        ])
        // An untype is a proposal: the file keeps both types.
        expect(fromTypeScript.files['configuration.json']).toBe(
            toCanonicalJson({
                denyList: ['80 Templates', '90 Locked Shed'],
                excludedNoteTypes: ['permanent-notes', 'movies'],
                noindexFolders: ['40 Writing']
            })
        )
        // The two published notes have the types of the fixture vault (maps of
        // content): none is excluded, so nothing is taken away. Their links
        // to the notes of the excluded types lose their targets, so both are
        // technical updates (rule 2 of the queue).
        const planned = JSON.parse(fromTypeScript.plan) as {
            edits: { action: string; path: string }[]
            forcedRemove: unknown[]
            update: unknown[]
        }
        expect(planned.edits.map((one) => `${one.action} ${one.path}`)).toEqual([
            'type permanent-notes',
            'type movies',
            'untype movies'
        ])
        expect(planned.forcedRemove).toEqual([])
        expect(planned.update).toEqual([PUBLISHED, WRITING])
        expect(JSON.parse(fromTypeScript.guards)).toMatchObject({
            excludedNoteTypes: ['permanent-notes', 'movies']
        })
    }, 300_000)
})

// R179, R182: the third-party and the all-rights-reserved note types, and
// R218: the private properties. Only the
// card of the publication center writes their edits (face `plugin`); the Rust
// program has no command for them, but it must read the log that holds them
// and the keys of the configuration, and say the same as the TypeScript side.
describe('parity of a content store with the lists that only the author sets (R179, R182, R218)', () => {
    test('both read the same edits.json with the six actions and the same configuration', async () => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const typescript = typescriptTool(vault, copy)
        const rust = rustTool(vault, copy)
        await typescript.publish([PUBLISHED, WRITING], '2031-04-01T08:00:00Z')
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore: copy,
            attachmentStorage: storageOf(copy)
        })
        const steps = [
            ['thirdparty', 'verses', '2031-04-02T08:00:00Z'],
            ['thirdparty', 'quotes', '2031-04-02T08:01:00Z'],
            ['unthirdparty', 'verses', '2031-04-02T08:02:00Z'],
            ['reserved', 'manuals', '2031-04-02T08:03:00Z'],
            ['reserved', 'quotes', '2031-04-02T08:04:00Z'],
            ['unreserved', 'manuals', '2031-04-02T08:05:00Z'],
            ['hide', 'Shelf mark', '2031-04-02T08:06:00Z'],
            ['show', 'lent_to', '2031-04-02T08:07:00Z']
        ] as const
        for (const [action, path, time] of steps) {
            const review = await reviewStoreSetting(device, { action, path })
            await changeStoreSetting(device, review, { time, device: DEVICE, face: 'plugin' })
        }
        const configuration = await readFile(join(copy, 'configuration.json'), 'utf8')
        expect(JSON.parse(configuration)).toMatchObject({
            thirdPartyNoteTypes: ['quotes'],
            allRightsReservedNoteTypes: ['quotes'],
            privateProperties: ['pledged_via', 'Shelf mark']
        })
        const log = JSON.parse(await readFile(join(copy, 'edits.json'), 'utf8')) as {
            edits: { action: string; state: string }[]
        }
        expect(log.edits.map((event) => `${event.action} ${event.state}`)).toEqual([
            'thirdparty applied',
            'thirdparty applied',
            'unthirdparty applied',
            'reserved applied',
            'reserved applied',
            'unreserved applied',
            'hide applied',
            'show applied'
        ])
        // Each side reads the same files: the guards list the events, and the
        // list is no guard, so it is no part of the report.
        const fromTypeScript = {
            guards: await typescript.guards(),
            status: await typescript.status()
        }
        const fromRust = { guards: await rust.guards(), status: await rust.status() }
        expect(fromRust).toEqual(fromTypeScript)
        expect(JSON.parse(fromRust.guards)).not.toHaveProperty('thirdPartyNoteTypes')
        expect(JSON.parse(fromRust.guards)).not.toHaveProperty('allRightsReservedNoteTypes')
        expect(
            (JSON.parse(fromRust.guards) as { edits: { action: string }[] }).edits.map(
                (event) => event.action
            )
        ).toEqual([
            'thirdparty',
            'thirdparty',
            'unthirdparty',
            'reserved',
            'reserved',
            'unreserved',
            'hide',
            'show'
        ])
        expect(JSON.parse(fromRust.guards)).not.toHaveProperty('privateProperties')
        // An edit of another list keeps the list, in the same bytes on both sides.
        await rust.edit('topic', 'garden', '2031-04-02T08:08:00Z')
        const kept = JSON.parse(await readFile(join(copy, 'configuration.json'), 'utf8')) as object
        expect(kept).toEqual({
            ...(JSON.parse(configuration) as object),
            homeTopics: ['garden']
        })
        expect(await typescript.guards()).toBe(await rust.guards())
    }, 300_000)
})

// R103: the list `noindexFolders` is for the site build. Both implementations
// accept it, keep it when they write the configuration, and refuse a wrong
// list with the same message.
describe.concurrent('parity of the noindex folders of the configuration', () => {
    test('both keep the list through a deny, and refuse a wrong list the same way', async () => {
        const outcome = async (
            toolOf: (vault: string, copy: string) => Tool,
            refusalOf: (vault: string, copy: string) => Promise<string>
        ): Promise<{ event: string; configuration: string; refused: string }> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = toolOf(vault, copy)
            await writeConfiguration(
                copy,
                JSON.stringify({ denyList: ['80 Templates'], noindexFolders: ['10 Garden'] })
            )
            const event = await tool.edit('deny', '30 People', '2031-04-02T08:00:00Z')
            const configuration = await readFile(join(copy, 'configuration.json'), 'utf8')
            await writeConfiguration(
                copy,
                JSON.stringify({ denyList: ['80 Templates'], noindexFolders: ['10 Garden/'] })
            )
            return { event, configuration, refused: await refusalOf(vault, copy) }
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () =>
                outcome(typescriptTool, async (vault, copy) => {
                    try {
                        await typescriptTool(vault, copy).guards()
                        return 'accepted'
                    } catch (error) {
                        return error instanceof Error ? error.message : ''
                    }
                }),
            () =>
                outcome(rustTool, async (vault, copy) => {
                    const result = await runRustProgram(program, [
                        'guards',
                        '--vault',
                        vault,
                        '--content-store',
                        copy
                    ])
                    return result.exitCode === 0 ? 'accepted' : result.stderr
                })
        )

        expect(fromRust.event).toBe(fromTypeScript.event)
        expect(fromRust.configuration).toBe(fromTypeScript.configuration)
        expect(fromTypeScript.configuration).toBe(
            toCanonicalJson({
                denyList: ['80 Templates', '30 People'],
                noindexFolders: ['10 Garden']
            })
        )
        const message =
            'configuration.json: the noindex folders entry "10 Garden/" is not a vault path'
        expect(fromTypeScript.refused).toContain(message)
        expect(fromRust.refused).toContain(message)
    }, 300_000)
})

/**
 * An edit of an agent through the MCP face of each implementation (the face
 * `mcp-server`): the event as canonical data, or `refused:` and the reason.
 */
async function agentEdit(
    side: 'typescript' | 'rust',
    vault: string,
    copy: string,
    action: EditAction,
    path: string,
    time: string,
    reason?: string
): Promise<string> {
    if (side === 'typescript') {
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore: copy,
            attachmentStorage: storageOf(copy)
        })
        try {
            const event = await edit(
                device,
                { action, path },
                { time, device: DEVICE, face: 'mcp-server' }
            )
            return toCanonicalJson({ edit: event })
        } catch (error) {
            return refusal(error instanceof Error ? error.message : '', reason)
        }
    }
    const child = Bun.spawn(
        [
            program,
            'mcp',
            '--vault',
            vault,
            '--content-store',
            copy,
            '--attachment-storage',
            storageOf(copy),
            '--no-deploy',
            '--device',
            DEVICE
        ],
        {
            env: {
                ...process.env,
                DSEBASTIEN_VAULT_PUBLISH_TEST_NOTE_TYPES: FIXTURE_NOTE_TYPES,
                DSEBASTIEN_VAULT_PUBLISH_TEST_MAIN_SITE: 'none',
                DSEBASTIEN_VAULT_PUBLISH_TEST_TIME: time
            },
            stdin: 'pipe',
            stdout: 'pipe',
            stderr: 'pipe'
        }
    )
    const request = {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: action, arguments: { path } }
    }
    void child.stdin.write(`${JSON.stringify(request)}\n`)
    void child.stdin.end()
    const out = await new Response(child.stdout).text()
    await child.exited
    const { result } = JSON.parse(out) as {
        result: { content: { text: string }[]; isError: boolean }
    }
    const text = result.content[0]?.text ?? ''
    return result.isError ? refusal(text, reason) : text
}

// R114, review of issue 136: the edits of the noindex folders in the cases
// that the review named. Each side runs on its own stores; the outcomes must
// be the same bytes.
describe.concurrent('parity of the noindex folders in the cases of the review (R114)', () => {
    const BASE = { denyList: ['80 Templates', '90 Locked Shed'] }

    async function compare(
        run: (side: 'typescript' | 'rust', vault: string, copy: string) => Promise<string[]>
    ): Promise<string[]> {
        const outcome = async (side: 'typescript' | 'rust'): Promise<string[]> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = (side === 'typescript' ? typescriptTool : rustTool)(vault, copy)
            const steps = await run(side, vault, copy)
            return [
                ...steps,
                await tool.guards(),
                await readFile(join(copy, 'configuration.json'), 'utf8'),
                await readFile(join(copy, 'edits.json'), 'utf8').catch(() => 'no edits.json')
            ]
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome('typescript'),
            () => outcome('rust')
        )
        expect(fromRust).toEqual(fromTypeScript)
        return fromTypeScript
    }

    const stateOf = (outcome: string | undefined): string =>
        outcome?.startsWith('refused: ') === true
            ? outcome
            : (JSON.parse(outcome ?? '{}') as { edit: { state: string } }).edit.state

    test('an index of an agent is a proposal on both faces, and both read its confirmation', async () => {
        const outcome = await compare(async (side, vault, copy) => {
            await writeConfiguration(
                copy,
                JSON.stringify({ ...BASE, noindexFolders: ['10 Garden', '40 Writing'] })
            )
            const proposed = await agentEdit(
                side,
                vault,
                copy,
                'index',
                '10 Garden',
                '2031-04-02T08:00:00Z'
            )
            // The same edit again waits for the open proposal.
            const again = await agentEdit(
                side,
                vault,
                copy,
                'index',
                '10 Garden',
                '2031-04-02T08:01:00Z',
                'an open proposal'
            )
            // Only the author confirms, in the view: the plugin writes the confirmation.
            const device = nodeDevice({
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
                vault,
                contentStore: copy,
                attachmentStorage: storageOf(copy)
            })
            const { edit: proposal } = JSON.parse(proposed) as { edit: { id: string } }
            await confirmProposal(
                device,
                { proposal: proposal.id, removes: [], affects: [], opens: [] },
                { time: '2031-04-02T09:00:00Z', device: DEVICE, face: 'plugin' }
            )
            // After the confirmation, the folder is no entry any more.
            const after = await agentEdit(
                side,
                vault,
                copy,
                'index',
                '10 Garden',
                '2031-04-02T10:00:00Z',
                'is not an entry of the noindex folders'
            )
            return [proposed, again, after]
        })
        expect(outcome.slice(0, 3).map(stateOf)).toEqual([
            'proposed',
            'refused: an open proposal',
            'refused: is not an entry of the noindex folders'
        ])
        expect(JSON.parse(outcome[3] ?? '{}')).toMatchObject({
            noindexFolders: ['40 Writing'],
            proposals: []
        })
    }, 300_000)

    test('both read the ignored paths that the publication center changed, and edit them the same way after (issue 164)', async () => {
        const BOARD = '10 Garden/Shed plan.canvas'
        const outcome = await compare(async (side, vault, copy) => {
            await writeFile(
                join(vault, BOARD),
                '{"nodes":[{"id":"t","type":"text","text":"Seeds","x":0,"y":0,"width":100,"height":50}],"edges":[]}\n'
            )
            const device = nodeDevice({
                noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
                vault,
                contentStore: copy,
                attachmentStorage: storageOf(copy)
            })
            const author = (time: string) => ({ time, device: DEVICE, face: 'plugin' as const })
            // The author adds the canvas from the settings of the center.
            const ignore = await reviewStoreSetting(device, { action: 'ignore', path: BOARD })
            const ignored = await changeStoreSetting(device, ignore, author('2031-04-02T08:00:00Z'))
            const again = await agentEdit(
                side,
                vault,
                copy,
                'ignore',
                BOARD,
                '2031-04-02T08:01:00Z',
                'already on the ignored paths'
            )
            // The author takes it off: a proposal and its confirmation, in one commit.
            const unignore = await reviewStoreSetting(device, { action: 'unignore', path: BOARD })
            const unignored = await changeStoreSetting(
                device,
                unignore,
                author('2031-04-02T08:02:00Z')
            )
            const after = await agentEdit(
                side,
                vault,
                copy,
                'ignore',
                BOARD,
                '2031-04-02T08:03:00Z'
            )
            return [
                toCanonicalJson([...ignored, ...unignored].map((event) => event.state)),
                again,
                after
            ]
        })
        expect(outcome[0]).toBe(toCanonicalJson(['applied', 'proposed', 'confirmed']))
        expect(outcome.slice(1, 3).map(stateOf)).toEqual([
            'refused: already on the ignored paths',
            'applied'
        ])
        expect(JSON.parse(outcome[3] ?? '{}')).toMatchObject({
            ignoredPaths: ['10 Garden/Shed plan.canvas'],
            proposals: []
        })
    }, 300_000)

    test('a key that the tool does not know stops every edit, also a proposal (issue 162)', async () => {
        const outcome = await compare(async (side, vault, copy) => {
            await writeConfiguration(
                copy,
                `{"denyList": ["80 Templates", "90 Locked Shed"], "noindexFolders": ["10 Garden"], "version": 1.0}`
            )
            const tool = (side === 'typescript' ? typescriptTool : rustTool)(vault, copy)
            const program = await tool.edit(
                'index',
                '10 Garden',
                '2031-04-02T08:00:00Z',
                'is not a key of this version of the tool'
            )
            const agent = await agentEdit(
                side,
                vault,
                copy,
                'index',
                '10 Garden',
                '2031-04-02T08:01:00Z',
                'is not a key of this version of the tool'
            )
            // The author corrects the key, so the guards command reads the file.
            await writeConfiguration(
                copy,
                JSON.stringify({ ...BASE, noindexFolders: ['10 Garden'] })
            )
            return [program, agent]
        })
        expect(outcome.slice(0, 2).map(stateOf)).toEqual([
            'refused: is not a key of this version of the tool',
            'refused: is not a key of this version of the tool'
        ])
    }, 300_000)

    test('a folder of the deny list can be a noindex folder too, and the guard still wins', async () => {
        const outcome = await compare(async (side, vault, copy) => {
            const tool = (side === 'typescript' ? typescriptTool : rustTool)(vault, copy)
            const noindex = await tool.edit('noindex', '90 Locked Shed', '2031-04-02T08:00:00Z')
            const agent = await agentEdit(
                side,
                vault,
                copy,
                'noindex',
                '10 Garden',
                '2031-04-02T08:01:00Z'
            )
            const deny = await tool.edit('deny', '10 Garden', '2031-04-02T08:02:00Z')
            return [noindex, agent, deny, await tool.status(), await tool.plan()]
        })
        expect(outcome.slice(0, 3).map(stateOf)).toEqual(['applied', 'applied', 'applied'])
        const guarded = JSON.parse(outcome[5] ?? '{}') as {
            denyList: string[]
            noindexFolders: string[]
        }
        expect(guarded.denyList).toEqual(['80 Templates', '90 Locked Shed', '10 Garden'])
        expect(guarded.noindexFolders).toEqual(['90 Locked Shed', '10 Garden'])
        // The notes of the denied folders stay candidates of no plan.
        const queue = JSON.parse(outcome[3] ?? '{}') as { new: string[] }
        expect(queue.new.some((path) => path.startsWith('10 Garden/'))).toBe(false)
    }, 300_000)

    test('a folder in another letter case or Unicode form is not the folder of the vault, nor the entry', async () => {
        const NFC = 'Café'
        const NFD = 'Café'
        const outcome = await compare(async (side, vault, copy) => {
            await mkdir(join(vault, NFC), { recursive: true })
            await writeFile(join(vault, NFC, 'Menu.md'), 'Menu\n')
            const tool = (side === 'typescript' ? typescriptTool : rustTool)(vault, copy)
            const at = '2031-04-02T08:00:00Z'
            return [
                await tool.edit('noindex', '10 garden', at, 'is not a folder of the vault'),
                await tool.edit('noindex', NFD, at, 'is not a folder of the vault'),
                await tool.edit('noindex', NFC, at),
                await tool.edit('index', NFD, at, 'is not an entry of the noindex folders'),
                await tool.edit('noindex', '10 Garden', at),
                await tool.edit('index', '10 GARDEN', at, 'is not an entry of the noindex folders')
            ]
        })
        expect(outcome.slice(0, 6).map(stateOf)).toEqual([
            'refused: is not a folder of the vault',
            'refused: is not a folder of the vault',
            'applied',
            'refused: is not an entry of the noindex folders',
            'applied',
            'refused: is not an entry of the noindex folders'
        ])
        expect(JSON.parse(outcome[6] ?? '{}')).toMatchObject({ noindexFolders: [NFC, '10 Garden'] })
    }, 300_000)
})

// R117: the plan names the folders that left or joined the deny list and the
// noindex folders since the last publication, with the same bytes.
describe.concurrent('parity of the folders of a change of the configuration (R117)', () => {
    test('both name the same folders in the plan, after a change by hand and an edit', async () => {
        const outcome = async (side: 'typescript' | 'rust'): Promise<string[]> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            const tool = (side === 'typescript' ? typescriptTool : rustTool)(vault, copy)
            const planOutput = async (): Promise<string> => {
                if (side === 'typescript') {
                    const device = nodeDevice({
                        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
                        vault,
                        contentStore: copy,
                        attachmentStorage: storageOf(copy)
                    })
                    const { output } = outcomeOfPlan(await plan(device, { include: [] }))
                    return output
                }
                const result = await runRustProgram(program, [
                    'plan',
                    '--vault',
                    vault,
                    '--content-store',
                    copy
                ])
                return new TextDecoder().decode(result.stdout)
            }
            await writeConfiguration(
                copy,
                JSON.stringify({
                    denyList: ['80 Templates', '90 Locked Shed'],
                    excludedNoteTypes: ['movies'],
                    noindexFolders: ['40 Writing']
                })
            )
            await tool.publish([PUBLISHED], '2031-04-01T08:00:00Z')
            const before = await planOutput()
            await writeConfiguration(
                copy,
                JSON.stringify({
                    denyList: ['90 Locked Shed'],
                    excludedNoteTypes: ['herbs'],
                    noindexFolders: ['20 Library']
                })
            )
            const changed = await planOutput()
            await tool.edit('deny', '30 People', '2031-04-02T08:00:00Z')
            await tool.edit('noindex', '40 Writing', '2031-04-02T08:01:00Z')
            return [before, changed, await planOutput()]
        }
        const [fromTypeScript, fromRust] = await bothSidesAtOnce(
            () => outcome('typescript'),
            () => outcome('rust')
        )

        expect(fromRust).toEqual(fromTypeScript)
        const [before, changed, after] = fromTypeScript.map(
            (text) =>
                JSON.parse(text) as {
                    configurationChanged: boolean
                    configurationFolders?: Record<string, string[]>
                }
        )
        expect(before?.configurationChanged).toBe(false)
        expect(before?.configurationFolders).toBeUndefined()
        expect(changed?.configurationFolders).toEqual({
            denyListAdded: [],
            denyListRemoved: ['80 Templates'],
            namePatternsAdded: [],
            excludedNoteTypesAdded: ['herbs'],
            namePatternsRemoved: [],
            excludedNoteTypesRemoved: ['movies'],
            noindexAdded: ['20 Library'],
            noindexRemoved: ['40 Writing']
        })
        expect(after?.configurationFolders).toEqual({
            denyListAdded: ['30 People'],
            denyListRemoved: ['80 Templates'],
            namePatternsAdded: [],
            excludedNoteTypesAdded: ['herbs'],
            namePatternsRemoved: [],
            excludedNoteTypesRemoved: ['movies'],
            noindexAdded: ['20 Library'],
            noindexRemoved: []
        })
    }, 300_000)
})
