import { beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    crashingStore,
    FIXTURE_NOTE_TYPES,
    gitEnvironment,
    makeContentStoreCopy,
    makeTestStores,
    rejectionOf,
    sealHead
} from '@dsebastien-website/testing'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import type { CanonicalValue } from '../apps/plugin/src/publishing/canonical.ts'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import type { Selection } from '../apps/plugin/src/publishing/plan.ts'
import {
    plan,
    publish,
    status,
    takedown,
    unlock,
    unpublish
} from '../apps/plugin/src/publishing/tool.ts'
import { buildRustProgram, runRustProgram } from './harness.ts'

// The parity rule (ADR 0009, TEST-03 of the spec): for the same input, the
// TypeScript and the Rust implementation write the same bytes in the canonical
// form: the publication plan without its id, the cleaned notes and the
// manifest. The vault after the publication is compared too (SEAM-02). A
// failure here blocks a release.

const TIME = '2031-04-01T08:00:00Z'
const DEVICE = 'garden-shed'

// Notes that give the comparison something to disagree on: a plain note, a
// note at the root, a note whose property is removed by the cleaning step, a
// name outside ASCII, and two names whose order differs between the code
// points and the UTF-16 units.
const NOTES = [
    '10 Garden/Frost dates explained.md',
    'Welcome.md',
    '10 Garden/Bean trellis.md',
    "20 Library/20.02 Recipes/Crème brûlée à l'érable.md",
    '10 Garden/🌱 Seedlings.md',
    '10 Garden/～ Pond.md',
    // Notes with links: every form of a link, a name that two notes have, a
    // link in a property, a link into a folder of the deny list, and names
    // with characters that a URL encodes.
    '10 Garden/Drip irrigation.md',
    '10 Garden/Herb bed/Thyme.md',
    '10 Garden/Seed swap day.md',
    '10 Garden/Watering schedule.md',
    '20 Library/20.02 Recipes/Recipes.md',
    // Notes with attachments: an image that two notes use, and an image in a
    // folder of the deny list, which no implementation may upload.
    '10 Garden/Garden plan.md',
    '10 Garden/Tool shed tour.md'
]

const MARK = String.fromCharCode(0xfeff)

// Notes in forms that the fixture vault does not have. Each one was a way to
// make the two implementations disagree, or to damage a note. They are written
// into the copy of the vault of each implementation before it runs.
const CRAFTED: Record<string, string> = {
    'Crafted/Windows line ends.md':
        '---\r\ntags: a\r\npublic_note: false\r\n---\r\nText\r\nMore\r\n',
    'Crafted/Byte order mark.md': `${MARK}---\ntags: a\n---\nText\n`,
    'Crafted/Mark and no properties.md': `${MARK}Text\n`,
    'Crafted/No properties.md': 'Text\n\n---\n\nMore text\n',
    'Crafted/Windows and no properties.md': 'Text\r\nMore\r\n',
    // Issue 239: a carriage return on the first line only, as another plugin
    // leaves a note when it writes its properties again.
    'Crafted/First line return.md': '---\r\ntags: a\n---\nText\n',
    'Crafted/Odd state.md':
        '---\npublic_note : true\ntags: a\n"public_note": false\npublic_note:\n  - x\n  - y\nlast: b\n---\nText\n',
    'Crafted/Never closed.md': '---\ntags: a\nText\n',
    'Crafted/Empty.md': '',
    'Crafted/Empty properties.md': '---\n---\nText\n',
    'Crafted/No line end.md': '---\ntags: a\n---',
    'Crafted/Lone return.md': 'One\rTwo\n',
    'Crafted/Ignore is false.md': '---\npublish_ignore: false\n---\nText\n',
    // Aliases in hard forms (issue 43): quotes with escapes, a comma inside
    // quotes, a comment, a reserved alias, a name in another Unicode form,
    // the key two times and Windows line ends. Issue 80: an item that is a
    // comment, and a comment line and a blank line inside the list.
    'Crafted/Aliases.md':
        '---\r\naliases:\r\n  - "Say \\"hi\\""\r\n  - \'It\'\'s\'\r\n# a comment line\r\n\r\n  - llms.txt\r\n  - # an empty item\r\n  - One # a comment\r\n  - Cafe\u0301\r\ntags: a\r\naliases: [Two, "Three, four", \'Five\']\r\n---\r\nText\r\n',
    // Properties in the flow form of YAML: the tool never writes into them.
    'Crafted/Flow form.md': '---\n{ "tags": ["a"] }\n---\nText\n',
    // Links in hard forms: another letter case, a table, paths from the folder
    // of the note and from the root, destinations to decode, and brackets
    // that open no link.
    'Crafted/Links.md': [
        '---',
        'related: "[[frost DATES explained]]"',
        'sources:',
        "  - '[[10 Garden/Herb bed/Mint|the plant]]'",
        '---',
        '| One | Two |',
        '| --- | --- |',
        '| [[Welcome\\|home]] | ![[🌱 Seedlings#Top]] |',
        '',
        'From here: [[../10 Garden/Bean trellis]], [[./Byte order mark]] and [[/Welcome]].',
        "Markdown: [a](../Welcome.md) [b](<Windows line ends.md>) [c](Cr%C3%A8me%20br%C3%BBl%C3%A9e%20%C3%A0%20l'%C3%A9rable.md#top) [d](https://garden.example/x) [e](Bad%ZZ.md) [f](%EF%BB%BFmark.md)",
        "Names: [[～ Pond]] [[CRÈME BRÛLÉE À L'ÉRABLE]] [[Mint]] [[Sprout.js]] [[日本の庭]] [[Nothing here]] [[Greenhouse alarm code]] [[Ignore is false]]",
        'Brackets: [[[Welcome]]] [[one [[Empty]] ]] [[ Odd state |x]] [[Never closed#part|y]] [[#Here]]',
        ''
    ].join('\n'),
    'Crafted/Links with Windows line ends.md':
        '[[Welcome]]\r\n[b](Welcome.md)\r\nAlone\r[[Empty]]\n',
    // A note whose folder enters the deny list after its publication.
    'Private/Diary.md': 'Diary\n'
}

// Notes that no implementation may publish. Both must refuse each one.
const REFUSED: Record<string, string> = {
    'Refused/Quoted key.md': '---\n"publish_ignore": yes # never\n---\nText\n',
    'Refused/Nested key.md': '---\nmeta:\n  publish_ignore: true\n---\nText\n',
    'Refused/Value below.md': '---\npublish_ignore:\n  - true\n---\nText\n',
    'Refused/Mark.md': `${MARK}---\npublish_ignore: true\n---\nText\n`,
    'Refused/Next line character.md': '---\npublish_ignore: false\u0085\n---\nText\n',
    'Refused/One line of JSON.md': '---\n{ "publish_ignore": true, "tags": ["a"] }\n---\nText\n',
    'Refused/Inside a word.md': '---\nnot_publish_ignore_x: 1\n---\nText\n'
}

// A note that cannot be read stops every plan, so it is not in the vault of the other cases.
const NOT_UTF8 = 'Refused/Not UTF-8.md'

/** Paths that no implementation may publish, with no file to write. */
const REFUSED_PATHS = [
    '90 Locked Shed/Shed inventory.md',
    '90 locked shed/Shed inventory.md',
    'Refused/Linked.md',
    'Refused/Linked folder/Shed inventory.md',
    './Welcome.md',
    'Welcome.MD',
    '10 Garden//Compost basics.md'
]

/** Writes the crafted notes, the refused notes and two symbolic links into a copy of the vault. */
async function craft(vault: string): Promise<void> {
    await mkdir(join(vault, 'Crafted'))
    await mkdir(join(vault, 'Refused'))
    await mkdir(join(vault, 'Private'))
    for (const [path, text] of Object.entries({ ...CRAFTED, ...REFUSED })) {
        await writeFile(join(vault, path), text)
    }
    await symlink(
        join(vault, '90 Locked Shed', 'Shed inventory.md'),
        join(vault, 'Refused/Linked.md')
    )
    await symlink(join(vault, '90 Locked Shed'), join(vault, 'Refused/Linked folder'))
}

/** Every note that both implementations publish in the parity run. */
const PUBLISHED = [...NOTES, ...Object.keys(CRAFTED)]

/** What one implementation left behind: each file as text, by its path. */
interface Result {
    /** The stored plans, without their ids: the records, sorted. */
    plans: string[]
    /** The files of the content store, the git folder left out. */
    store: Record<string, string>
    /** The files of the vault. Attachments are compared as their bytes in hexadecimal. */
    vault: Record<string, string>
    /** The files of the attachment storage, by their names, as their bytes in hexadecimal. */
    storage: Record<string, string>
}

async function filesOf(folder: string): Promise<Record<string, string>> {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    const files: Record<string, string> = {}
    for (const entry of entries) {
        const path = join(entry.parentPath, entry.name)
        const name = path.slice(folder.length + 1).replaceAll('\\', '/')
        // A symbolic link is not a file here: `isFile` is false for it.
        if (entry.isFile() && !name.startsWith('.git/')) {
            const bytes = await Bun.file(path).bytes()
            // With the byte order mark kept: it is a part of what the implementations write.
            files[name] = name.endsWith('.png')
                ? bytes.toHex()
                : new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)
        }
    }
    return Object.fromEntries(Object.entries(files).sort(([one], [two]) => (one < two ? -1 : 1)))
}

/** The files of the attachment storage of a copy, by their names, as their bytes in hexadecimal. */
async function storageFilesOf(copy: string): Promise<Record<string, string>> {
    const files: Record<string, string> = {}
    for (const entry of await readdir(storageOf(copy), { withFileTypes: true })) {
        files[entry.name] = entry.isFile()
            ? (await Bun.file(join(storageOf(copy), entry.name)).bytes()).toHex()
            : 'not a file'
    }
    return Object.fromEntries(Object.entries(files).sort(([one], [two]) => (one < two ? -1 : 1)))
}

async function resultOf(vault: string, copy: string): Promise<Result> {
    const plans = await filesOf(join(copy, '.git', 'vault-publish', 'plans'))
    return {
        plans: Object.values(plans).sort(),
        store: await filesOf(copy),
        vault: await filesOf(vault),
        storage: await storageFilesOf(copy)
    }
}

/**
 * The attachment storage of the test of a copy: `makeTestStores` makes it
 * next to the copy, in the folder of the test.
 */
function storageOf(copy: string): string {
    return join(dirname(copy), 'attachment-storage')
}

type Implementation = (
    vault: string,
    copy: string,
    include: readonly string[],
    time?: string
) => Promise<void>

const typescript: Implementation = async (vault, copy, include, time = TIME) => {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storageOf(copy)
    })
    const planned = await plan(device, { include })
    await publish(device, planned.id, { time, device: DEVICE, face: 'command-line' })
}

let program: string

const rust: Implementation = async (vault, copy, include, time = TIME) => {
    const places = ['--vault', vault, '--content-store', copy]
    const planned = await runRustProgram(program, [
        'plan',
        ...places,
        ...include.flatMap((path) => ['--include', path])
    ])
    expect(withoutListWarnings(planned.stderr)).toBe('')
    const output: unknown = JSON.parse(new TextDecoder().decode(planned.stdout))
    const id = typeof output === 'object' && output !== null && 'id' in output ? output.id : ''
    const published = await runRustProgram(program, [
        'publish',
        ...places,
        '--attachment-storage',
        storageOf(copy),
        '--no-deploy',
        '--plan',
        String(id),
        '--time',
        time
    ])
    expect(published.stderr).toBe('')
}

/** Runs one implementation on stores of its own and gives what it left behind. */
async function run(implementation: Implementation, include: readonly string[]): Promise<Result> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await craft(vault)
    await implementation(vault, copy, include)
    return await resultOf(vault, copy)
}

beforeAll(async () => {
    program = await buildRustProgram()
}, 600_000)

describe('parity of a first publication', () => {
    let fromTypeScript: Result
    let fromRust: Result

    beforeAll(async () => {
        fromTypeScript = await run(typescript, PUBLISHED)
        fromRust = await run(rust, PUBLISHED)
    }, 120_000)

    test('both implementations store the same plan', () => {
        expect(fromRust.plans).toEqual(fromTypeScript.plans)
        expect(fromTypeScript.plans.length).toBe(1)
    })

    test('both implementations write the same content store', () => {
        expect(fromRust.store).toEqual(fromTypeScript.store)
    })

    test('both implementations leave the same vault', () => {
        expect(fromRust.vault).toEqual(fromTypeScript.vault)
    })

    test('both implementations fill the same attachment storage', () => {
        expect(fromRust.storage).toEqual(fromTypeScript.storage)
        // The image of the garden plan, and not the key of the locked shed.
        expect(Object.keys(fromTypeScript.storage)).toEqual([IMAGE_KEY])
    })

    // The comparison must have something to compare.
    test('the publication wrote every note, its manifest entry and its property', () => {
        const files = Object.keys(fromTypeScript.store)
        expect(files.filter((file) => file.startsWith('notes/')).sort()).toEqual(
            PUBLISHED.map((note) => `notes/${note}`).sort()
        )
        expect(files.filter((file) => file.startsWith('manifest/')).length).toBe(PUBLISHED.length)
        for (const note of PUBLISHED.filter((path) => path !== 'Crafted/Flow form.md')) {
            expect(fromTypeScript.vault[note], note).toMatch(/(^|\n)public_note: true(\r?\n|$)/)
        }
    })

    // What the canonical form says about the crafted notes, stated by hand.
    test('the crafted notes are cleaned and corrected as the canonical form says', () => {
        const store = fromRust.store
        const vault = fromRust.vault
        expect(store['notes/Crafted/Windows line ends.md']).toBe('---\ntags: a\n---\nText\nMore\n')
        expect(vault['Crafted/Windows line ends.md']).toBe(
            '---\r\ntags: a\r\npublic_note: true\r\n---\r\nText\r\nMore\r\n'
        )
        expect(store['notes/Crafted/Byte order mark.md']).toBe('---\ntags: a\n---\nText\n')
        expect(vault['Crafted/Byte order mark.md']).toBe(
            `${MARK}---\ntags: a\npublic_note: true\n---\nText\n`
        )
        expect(vault['Crafted/Mark and no properties.md']).toBe(
            `${MARK}---\npublic_note: true\n---\nText\n`
        )
        expect(store['notes/Crafted/Odd state.md']).toBe('---\ntags: a\nlast: b\n---\nText\n')
        expect(vault['Crafted/Odd state.md']).toBe(
            '---\npublic_note: true\ntags: a\nlast: b\n---\nText\n'
        )
        expect(vault['Crafted/Windows and no properties.md']).toBe(
            '---\r\npublic_note: true\r\n---\r\nText\r\nMore\r\n'
        )
        expect(vault['Crafted/First line return.md']).toBe(
            '---\r\ntags: a\npublic_note: true\n---\nText\n'
        )
        expect(vault['Crafted/Empty.md']).toBe('---\npublic_note: true\n---\n')
        expect(store['notes/Crafted/Lone return.md']).toBe('One\rTwo\n')
        expect(store['notes/Crafted/Flow form.md']).toBe('---\n{ "tags": ["a"] }\n---\nText\n')
        expect(vault['Crafted/Flow form.md']).toBe('---\n{ "tags": ["a"] }\n---\nText\n')
    })

    // The order of the code points, not the order of the UTF-16 units.
    test('the plan lists the notes in the order of the canonical form', () => {
        const record: unknown = JSON.parse(fromRust.plans[0] ?? '{}')
        const publish: unknown =
            typeof record === 'object' && record !== null && 'plan' in record
                ? (record.plan as { publish?: unknown }).publish
                : undefined
        const fixtureNotes = Array.isArray(publish)
            ? publish.filter((path) => typeof path === 'string' && NOTES.includes(path))
            : []
        expect(fixtureNotes).toEqual([
            '10 Garden/Bean trellis.md',
            '10 Garden/Drip irrigation.md',
            '10 Garden/Frost dates explained.md',
            '10 Garden/Garden plan.md',
            '10 Garden/Herb bed/Thyme.md',
            '10 Garden/Seed swap day.md',
            '10 Garden/Tool shed tour.md',
            '10 Garden/Watering schedule.md',
            '10 Garden/～ Pond.md',
            '10 Garden/🌱 Seedlings.md',
            "20 Library/20.02 Recipes/Crème brûlée à l'érable.md",
            '20 Library/20.02 Recipes/Recipes.md',
            'Welcome.md'
        ])
    })
})

// The publication queue (issue 33). Each implementation goes through the same
// story on stores of its own: a first publication, then what an author and
// another device do, then the queue, a plan with paths to include, to hold and
// to remove, and its publication.

const LATER = '2031-04-02T09:00:00Z'

/** One implementation on one vault and one copy of the content store. Every result is text in the canonical form. */
interface Tool {
    status(): Promise<string>
    /** Makes the plan of a selection, applies it, and gives the plan and the lists of paths of the report. */
    publish(
        selection: Selection,
        time: string
    ): Promise<{ plan: string; lists: string; report: string }>
    /** Unpublishes the notes in one step, and gives the lists of paths of the report. */
    unpublish(paths: readonly string[], time: string): Promise<string>
    /** Takes the notes down, and gives the lists of paths of the report. */
    takedown(paths: readonly string[], time: string): Promise<string>
}

/** The lists of paths of a report: the texts for a person are outside the parity rule. */
function reportLists(report: Record<string, unknown>): string {
    const pathsOf = (list: unknown): string[] =>
        Array.isArray(list)
            ? list.map((item: unknown) => {
                  if (typeof item === 'string') {
                      return item
                  }
                  // A move: its two paths (R66).
                  const { path, from, to } = item as { path?: string; from?: string; to?: string }
                  return path ?? `${from ?? ''} -> ${to ?? ''}`
              })
            : []
    return toCanonicalJson(
        Object.fromEntries(Object.keys(report).map((key) => [key, pathsOf(report[key])]))
    )
}

function typescriptTool(vault: string, copy: string): Tool {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storageOf(copy)
    })
    return {
        status: async () => toCanonicalJson(await status(device)),
        async publish(selection, time) {
            const planned = await plan(device, selection)
            const report = await publish(device, planned.id, {
                time,
                device: DEVICE,
                face: 'command-line'
            })
            return {
                plan: toCanonicalJson(planned.plan),
                // The frozen lists of the plan (R71) and its notes held for the
                // size limit of an attachment (issue 72), compared too.
                lists: toCanonicalJson({
                    // The attachments that leave the site (issue 135).
                    attachmentsRemoved: planned.attachmentsRemoved,
                    // A change of configuration.json by hand (issue 108).
                    configurationChanged: planned.configurationChanged,
                    listsNotRefreshed: planned.listsNotRefreshed,
                    liveQueries: planned.liveQueries,
                    tooLarge: planned.tooLarge,
                    // The canvases of the plan (issue 161): the reasons are
                    // texts for a person, so only the held paths.
                    withheldCards: planned.withheldCards,
                    heldCanvases: planned.heldCanvases.map((held) => held.path)
                }),
                report: reportLists(report)
            }
        },
        async unpublish(paths, time) {
            const run = { time, device: DEVICE, face: 'command-line' } as const
            return reportLists(await unpublish(device, paths, run))
        },
        async takedown(paths, time) {
            const run = { time, device: DEVICE, face: 'command-line' } as const
            return reportLists(await takedown(device, paths, run))
        }
    }
}

/**
 * The error output of the Rust program without the warnings of a plan about
 * its frozen lists (R71) and a change of the configuration by hand (issue
 * 108): the TypeScript face has no such output, and the values themselves
 * are compared.
 */
function withoutListWarnings(stderr: string): string {
    return stderr
        .split('\n')
        .filter(
            (line) =>
                !/^warning: \d+ notes of the plan have (Dataview lists|a live Dataview or Bases block)/u.test(
                    line
                ) &&
                // The warning of configurationChanged (issue 108): the value
                // itself is compared.
                !line.startsWith(
                    'warning: configuration.json changed since the last publication'
                ) &&
                // A takedown with --no-deploy waits for its deploy (issue 32):
                // status says so, outside its report.
                !line.startsWith('warning: a takedown waits for a deploy that succeeds') &&
                // The canvases of a plan (issue 161): the values themselves
                // are compared.
                !/^warning: ".*" (is held|has \d+ withheld cards?)/u.test(line)
        )
        .join('\n')
}

function rustTool(vault: string, copy: string): Tool {
    const places = ['--vault', vault, '--content-store', copy]
    const run = async (command: string, args: readonly string[]): Promise<string> => {
        const result = await runRustProgram(program, [command, ...places, ...args])
        expect(withoutListWarnings(result.stderr), command).toBe('')
        return new TextDecoder().decode(result.stdout)
    }
    return {
        status: () => run('status', []),
        async publish(selection, time) {
            const planned = JSON.parse(
                await run('plan', [
                    ...selection.include.map((path) => `--include=${path}`),
                    ...(selection.hold ?? []).map((path) => `--hold=${path}`),
                    ...(selection.remove ?? []).map((path) => `--remove=${path}`),
                    ...(selection.pair ?? []).flatMap((pairing) => [
                        '--pair',
                        pairing.from,
                        pairing.to
                    ]),
                    ...(selection.accept ?? []).map((path) => `--accept=${path}`)
                ])
            ) as {
                id: string
                plan: Record<string, CanonicalValue>
                attachmentsRemoved: CanonicalValue
                configurationChanged: boolean
                listsNotRefreshed: string[]
                liveQueries: string[]
                tooLarge: CanonicalValue
                withheldCards: CanonicalValue
                heldCanvases: { path: string }[]
            }
            const report = JSON.parse(
                await run('publish', [
                    '--attachment-storage',
                    storageOf(copy),
                    '--no-deploy',
                    '--plan',
                    planned.id,
                    '--time',
                    time,
                    '--device',
                    DEVICE
                ])
            ) as Record<string, unknown>
            return {
                plan: toCanonicalJson(planned.plan),
                // The frozen lists of the plan (R71) and its notes held for the
                // size limit of an attachment (issue 72), compared too.
                lists: toCanonicalJson({
                    // The attachments that leave the site (issue 135).
                    attachmentsRemoved: planned.attachmentsRemoved,
                    // A change of configuration.json by hand (issue 108).
                    configurationChanged: planned.configurationChanged,
                    listsNotRefreshed: planned.listsNotRefreshed,
                    liveQueries: planned.liveQueries,
                    tooLarge: planned.tooLarge,
                    // The canvases of the plan (issue 161): the reasons are
                    // texts for a person, so only the held paths.
                    withheldCards: planned.withheldCards,
                    heldCanvases: planned.heldCanvases.map((held) => held.path)
                }),
                report: reportLists(report)
            }
        },
        async unpublish(paths, time) {
            const output = await run('unpublish', [
                '--attachment-storage',
                storageOf(copy),
                '--no-deploy',
                ...paths.map((path) => `--path=${path}`),
                '--time',
                time,
                '--device',
                DEVICE
            ])
            return reportLists(JSON.parse(output) as Record<string, unknown>)
        },
        async takedown(paths, time) {
            const result = await runRustProgram(program, [
                'takedown',
                '--vault',
                vault,
                '--content-store',
                copy,
                '--attachment-storage',
                storageOf(copy),
                '--no-deploy',
                ...paths.map((path) => `--path=${path}`),
                '--time',
                time,
                '--device',
                DEVICE
            ])
            expect(result.stderr, 'takedown').toBe('')
            return reportLists(
                JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, unknown>
            )
        }
    }
}

async function git(cwd: string, ...args: string[]): Promise<void> {
    const child = Bun.spawn(['git', ...args], { cwd, env: gitEnvironment(), stderr: 'pipe' })
    const errors = await new Response(child.stderr).text()
    if ((await child.exited) !== 0) {
        throw new Error(`git ${args.join(' ')} failed: ${errors.trim()}`)
    }
}

const IMAGE = 'Attachments/garden-plan.png'
const IMAGE_KEY = 'a9526809f9da4f3a083bceb07247ac2633b41de1ddf9cad8d37e0a518b550a33'
/** A PNG of 32 by 24 pixels: its first chunk only, which is all that the tool reads. */
const REDRAWN = Uint8Array.fromHex(
    '89504e470d0a1a0a0000000d49484452000000200000001808020000000000000000'
)
const REDRAWN_KEY = 'f4ce26a633c530efc831188f555500004d8f10597a9a70e4ad518868e2e8fdca'
const PLAN = '10 Garden/Garden plan.md'
const TOUR = '10 Garden/Tool shed tour.md'
const EDITED = '10 Garden/Frost dates explained.md'
const EDITED_WINDOWS = 'Crafted/Windows line ends.md'
const HELD = 'Welcome.md'
const MISSING = '10 Garden/～ Pond.md'
const GUARDED = 'Crafted/No properties.md'
const TECHNICAL = '10 Garden/🌱 Seedlings.md'
const UNPUBLISHED = 'Crafted/Lone return.md'
const HAND = 'Crafted/Byte order mark.md'
const NEW = 'Crafted/New note.md'
const WRONG = 'Crafted/Wrong property.md'
const DENIED = 'Private/Diary.md'
const MOVED = 'Crafted/Empty properties.md'
const MOVED_TO = '90 Locked Shed/Attachments/empty PROPERTIES.md'
const LINKS = 'Crafted/Links.md'
const LINKING = '10 Garden/Drip irrigation.md'
const TARGET = '10 Garden/Water butt.md'

/** What the author and another device do after the first publication. */
async function change(vault: string, copy: string): Promise<void> {
    const append = async (path: string, text: string): Promise<void> => {
        const file = join(vault, path)
        const before = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
            await Bun.file(file).bytes()
        )
        await writeFile(file, before + text)
    }
    await append(EDITED, '\nA second paragraph.\n')
    await append(EDITED_WINDOWS, 'A third line\r\n')
    await append(HELD, '\nA change that is not ready.\n')
    await rm(join(vault, MISSING))
    await writeFile(join(vault, GUARDED), '---\npublish_ignore: true\n---\nText\n')
    // The author removes the property of a published note by hand.
    await writeFile(join(vault, HAND), `${MARK}---\ntags: a\n---\nText\n`)
    await writeFile(join(vault, NEW), '---\r\ntags: a\r\n---\r\nNew\r\n')
    // A note that carries the property by mistake and that nobody selects.
    await writeFile(join(vault, WRONG), `${MARK}---\npublic_note: true\n---\nNever selected\n`)
    // The author moves a published note into a folder of the deny list, with another letter case.
    await rename(join(vault, MOVED), join(vault, MOVED_TO))
    // The author makes a note that a published note names in a link.
    await writeFile(join(vault, TARGET), 'Another name of the barrel\n')

    // The author draws the plan of the garden again: a larger image.
    await writeFile(join(vault, IMAGE), REDRAWN)

    // Another device puts the folder of a published note on the deny list.
    await writeFile(
        join(copy, 'configuration.json'),
        '{\n  "denyList": ["80 Templates", "90 Locked Shed", "Private"]\n}\n'
    )
    await git(copy, 'add', '--', 'configuration.json')
    await git(copy, 'commit', '--quiet', '--message', 'A folder enters the deny list')
    await sealHead(copy)
    await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')

    // The entry of one note comes from an older version of the cleaning step.
    for (const file of await readdir(join(copy, 'manifest'))) {
        const path = join(copy, 'manifest', file)
        const entry = (await Bun.file(path).json()) as Record<string, CanonicalValue>
        if (entry['path'] === TECHNICAL) {
            await writeFile(path, toCanonicalJson({ ...entry, cleaningVersion: 0 }))
            await git(copy, 'add', '--', `manifest/${file}`)
            await git(copy, 'commit', '--quiet', '--message', 'An entry of an older version')
            await sealHead(copy)
            await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
        }
    }
}

/** What one implementation gave at each step of the story. */
interface Story {
    queueBefore: string
    publication: { plan: string; report: string }
    queueAfter: string
    left: Result
}

async function story(toolOf: (vault: string, copy: string) => Tool): Promise<Story> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await craft(vault)
    const tool = toolOf(vault, copy)
    await tool.publish({ include: PUBLISHED }, TIME)
    await change(vault, copy)
    const queueBefore = await tool.status()
    const publication = await tool.publish(
        // A publication of the command line program applies forced removals
        // only when accept names them (rule 10 of the edits of the guards).
        { include: [NEW], hold: [HELD], remove: [UNPUBLISHED], accept: [MOVED, GUARDED, DENIED] },
        LATER
    )
    return {
        queueBefore,
        publication,
        queueAfter: await tool.status(),
        left: await resultOf(vault, copy)
    }
}

describe('parity of the publication queue', () => {
    let fromTypeScript: Story
    let fromRust: Story

    beforeAll(async () => {
        fromTypeScript = await story(typescriptTool)
        fromRust = await story(rustTool)
    }, 120_000)

    test('both implementations give the same queue', () => {
        expect(fromRust.queueBefore).toBe(fromTypeScript.queueBefore)
        expect(fromRust.queueAfter).toBe(fromTypeScript.queueAfter)
    })

    test('both implementations make the same plan and the same report', () => {
        expect(fromRust.publication).toEqual(fromTypeScript.publication)
    })

    test('both implementations store the same plans', () => {
        expect(fromRust.left.plans).toEqual(fromTypeScript.left.plans)
        expect(fromTypeScript.left.plans.length).toBe(2)
    })

    test('both implementations write the same content store', () => {
        expect(fromRust.left.store).toEqual(fromTypeScript.left.store)
    })

    test('both implementations leave the same vault', () => {
        expect(fromRust.left.vault).toEqual(fromTypeScript.left.vault)
    })

    test('both implementations leave the same attachment storage', () => {
        expect(fromRust.left.storage).toEqual(fromTypeScript.left.storage)
        expect(Object.keys(fromTypeScript.left.storage)).toEqual([REDRAWN_KEY])
    })

    // The comparison must have something to compare. The expected values are stated by hand.
    test('the queue has a note in each list', () => {
        const queue = JSON.parse(fromRust.queueBefore) as Record<string, string[]>
        expect(queue['changed']).toEqual([
            LINKING,
            EDITED,
            PLAN,
            TOUR,
            TECHNICAL,
            LINKS,
            EDITED_WINDOWS,
            HELD
        ])
        // An older version of the cleaning step, a target that was made, a
        // target that is missing, and an image that changed.
        expect(queue['technicalUpdates']).toEqual([LINKING, PLAN, TOUR, TECHNICAL, LINKS])
        expect(queue['toRemove']).toEqual([MISSING, MOVED, GUARDED, DENIED])
        expect(queue['new']).toContain(NEW)
        expect(queue['new']).toContain(TARGET)
        expect(queue['new']).toContain(WRONG)
        expect(queue['unchanged']).toContain(HAND)
        expect(queue['unchanged']).toContain(UNPUBLISHED)
    })

    test('the publication does what the selection says', () => {
        expect(JSON.parse(fromRust.publication.plan)).toEqual({
            edits: [],
            // The note that moved into a folder of the deny list, the note with
            // the ignore property, and the note in the new folder of the deny list.
            forcedRemove: [MOVED, GUARDED, DENIED],
            guardedAttachments: [],
            move: [],
            publish: [NEW],
            remove: [UNPUBLISHED],
            update: [LINKING, EDITED, PLAN, TOUR, TECHNICAL, LINKS, EDITED_WINDOWS]
        })
        const report = JSON.parse(fromRust.publication.report) as Record<string, string[]>
        expect(report['published']).toEqual([NEW])
        expect(report['updated']).toEqual([
            LINKING,
            EDITED,
            PLAN,
            TOUR,
            TECHNICAL,
            LINKS,
            EDITED_WINDOWS
        ])
        expect(report['attachmentsUploaded']).toEqual([REDRAWN_KEY])
        expect(report['attachmentsDeleted']).toEqual([IMAGE_KEY])
        expect(report['removed']).toEqual([UNPUBLISHED])
        expect(report['forcedRemoved']).toEqual([MOVED, GUARDED, DENIED])
        expect(report['skipped']).toEqual([HELD])
        expect(report['failed']).toEqual([])
        expect(report['propertySet']).toEqual([HAND, NEW])
        expect(report['propertyRemoved']).toEqual([UNPUBLISHED, WRONG])

        const { store, vault } = fromRust.left
        expect(store[`notes/${NEW}`]).toBe('---\ntags: a\n---\nNew\n')
        expect(store[`notes/${UNPUBLISHED}`]).toBeUndefined()
        expect(store[`notes/${WRONG}`]).toBeUndefined()
        expect(store[`notes/${EDITED_WINDOWS}`]).toBe(
            '---\ntags: a\n---\nText\nMore\nA third line\n'
        )
        expect(vault[NEW]).toBe('---\r\ntags: a\r\npublic_note: true\r\n---\r\nNew\r\n')
        expect(vault[WRONG]).toBe(`${MARK}Never selected\n`)
        expect(vault[HAND]).toBe(`${MARK}---\ntags: a\npublic_note: true\n---\nText\n`)
        expect(vault[UNPUBLISHED]).toBe('One\rTwo\n')
        // The forced removals left the content store. The note in the folder
        // of the deny list is not written in the vault.
        expect(store[`notes/${GUARDED}`]).toBeUndefined()
        expect(store[`notes/${MOVED}`]).toBeUndefined()
        expect(vault[MOVED_TO]).toBe('---\npublic_note: true\n---\nText\n')
        expect(store[`notes/${DENIED}`]).toBeUndefined()
        expect(Object.values(store).filter((text) => text.includes(`"path": "${DENIED}"`))).toEqual(
            []
        )
        expect(vault[GUARDED]).toBe('---\npublish_ignore: true\n---\nText\n')
        expect(vault[DENIED]).toBe('---\npublic_note: true\n---\nDiary\n')

        const after = JSON.parse(fromRust.queueAfter) as Record<string, string[]>
        expect(after['changed']).toEqual([HELD])
        expect(after['technicalUpdates']).toEqual([])
        expect(after['toRemove']).toEqual([MISSING])
        expect(after['new']).toContain(UNPUBLISHED)
    })

    test('the manifest names the target of each form of a link', () => {
        const linksOf = (note: string): unknown[] => {
            for (const [file, text] of Object.entries(fromRust.left.store)) {
                if (file.startsWith('manifest/')) {
                    const entry = JSON.parse(text) as { path: string; links: unknown[] }
                    if (entry.path === note) {
                        return entry.links
                    }
                }
            }
            throw new Error(`the manifest has no entry for "${note}"`)
        }
        const creme = "20 Library/20.02 Recipes/Crème brûlée à l'érable.md"
        const links = linksOf(LINKS)
        for (const [link, path] of [
            ['frost DATES explained', EDITED],
            ['10 Garden/Herb bed/Mint', '10 Garden/Herb bed/Mint.md'],
            ['Welcome', 'Welcome.md'],
            ['🌱 Seedlings', TECHNICAL],
            ['../10 Garden/Bean trellis', '10 Garden/Bean trellis.md'],
            ['./Byte order mark', HAND],
            ['/Welcome', 'Welcome.md'],
            ['../Welcome.md', 'Welcome.md'],
            ['Windows line ends.md', EDITED_WINDOWS],
            ["Crème brûlée à l'érable.md", creme],
            ["CRÈME BRÛLÉE À L'ÉRABLE", creme],
            ['Mint', '10 Garden/Herb bed/Mint.md'],
            ['Sprout.js', '20 Library/Sprout.js.md'],
            ['日本の庭', '10 Garden/日本の庭.md'],
            ['Ignore is false', 'Crafted/Ignore is false.md'],
            ['Empty', 'Crafted/Empty.md'],
            ['Odd state', 'Crafted/Odd state.md'],
            ['Never closed', 'Crafted/Never closed.md']
        ] as const) {
            expect(links, link).toContainEqual({ link, path })
        }
        // No item for a name that no note has, for a note in a folder of the
        // deny list, for a destination that is not a file of the vault, and
        // for the note that went missing after the first publication.
        expect(links).toHaveLength(18)
        // The link whose target was made after the first publication.
        expect(linksOf(LINKING)).toContainEqual({ link: 'Water butt', path: TARGET })
        expect(linksOf('Crafted/Links with Windows line ends.md')).toEqual([
            { link: 'Empty', path: 'Crafted/Empty.md' },
            { link: 'Welcome', path: 'Welcome.md' },
            { link: 'Welcome.md', path: 'Welcome.md' }
        ])
    })
})

// An unpublish and a takedown (issue 38). Each implementation publishes the
// fixture, unpublishes one note while another note is changed, then takes down
// two notes that share an image and the unpublished note.

const LATEST = '2031-04-03T10:00:00Z'

interface Removals {
    unpublished: string
    takenDown: string
    queue: string
    left: Result
}

async function removals(toolOf: (vault: string, copy: string) => Tool): Promise<Removals> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await craft(vault)
    const tool = toolOf(vault, copy)
    await tool.publish({ include: PUBLISHED }, TIME)
    const file = join(vault, EDITED)
    await writeFile(file, `${await Bun.file(file).text()}\nA second paragraph.\n`)
    const unpublished = await tool.unpublish([HELD], LATER)
    const takenDown = await tool.takedown([TOUR, HELD, PLAN], LATEST)
    return { unpublished, takenDown, queue: await tool.status(), left: await resultOf(vault, copy) }
}

describe('parity of an unpublish and a takedown', () => {
    let fromTypeScript: Removals
    let fromRust: Removals

    beforeAll(async () => {
        fromTypeScript = await removals(typescriptTool)
        fromRust = await removals(rustTool)
    }, 120_000)

    test('both implementations give the same reports and the same queue', () => {
        expect(fromRust.unpublished).toBe(fromTypeScript.unpublished)
        expect(fromRust.takenDown).toBe(fromTypeScript.takenDown)
        expect(fromRust.queue).toBe(fromTypeScript.queue)
    })

    test('both implementations leave the same content store, vault, storage and plans', () => {
        expect(fromRust.left).toEqual(fromTypeScript.left)
    })

    // The comparison must have something to compare. The expected values are stated by hand.
    test('the unpublish held the changed note, and the takedown removed the three notes and their image', () => {
        const unpublished = JSON.parse(fromRust.unpublished) as Record<string, string[]>
        expect(unpublished['removed']).toEqual([HELD])
        expect(unpublished['skipped']).toEqual([EDITED])
        expect(JSON.parse(fromRust.takenDown)).toEqual({
            attachmentsDeleted: [IMAGE_KEY],
            propertyRemoved: [PLAN, TOUR],
            storageWarnings: [],
            takenDown: [PLAN, TOUR, HELD],
            warnings: []
        })
        const files = Object.keys(fromRust.left.store)
        for (const note of [PLAN, TOUR, HELD]) {
            expect(files, note).not.toContain(`notes/${note}`)
            expect(fromRust.left.vault[note], note).not.toMatch(/public_note/)
        }
        // Each note taken down leaves a gone entry, its paths only (issue 224).
        const manifest = files.filter((name) => name.startsWith('manifest/'))
        expect(manifest.length).toBe(PUBLISHED.length)
        const gone = manifest
            .map((name) => JSON.parse(String(fromRust.left.store[name])) as Record<string, unknown>)
            .filter((entry) => [PLAN, TOUR, HELD].includes(String(entry['path'])))
        expect(gone.map((entry) => entry['path']).sort()).toEqual([PLAN, TOUR, HELD].sort())
        for (const entry of gone) {
            expect(entry).toMatchObject({
                aliases: [],
                attachments: [],
                links: [],
                state: 'unpublished'
            })
        }
        expect(Object.keys(fromRust.left.storage)).toEqual([])
    })
})

// Renames (issue 37, section 18.6 of the spec). Each implementation publishes
// the notes, then the plugin of one device records a folder rename that moves
// a published note and candidates, the plugin of another device records a
// move with another name, and a move into a folder of the deny list with
// another name; the author moves a note while Obsidian is closed and confirms
// the pairing. Both must give the same queue, plan, report and stores.

const JOURNALS = join('.obsidian', 'plugins', 'dsebastien-vault-publish', 'renames')
const POND = '10 Garden/～ Pond.md'
const TRELLIS = '10 Garden/Bean trellis.md'
const THYME = '10 Garden/Herb bed/Thyme.md'
const WELCOME = 'Welcome.md'

interface Renames {
    queue: string
    publication: { plan: string; report: string }
    after: string
    left: Result
}

/** A line of a rename journal, as the plugin writes it. */
function journalLine(from: string, to: string, time: string, kind = 'note'): string {
    return `${JSON.stringify({ from, kind, time, to })}\n`
}

async function renames(toolOf: (vault: string, copy: string) => Tool): Promise<Renames> {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    const tool = toolOf(vault, copy)
    await tool.publish({ include: NOTES }, TIME)
    const move = async (from: string, to: string): Promise<void> => {
        await mkdir(dirname(join(vault, to)), { recursive: true })
        await rename(join(vault, from), join(vault, to))
    }
    await move('10 Garden/Herb bed', '10 Garden/Herbs')
    await move(POND, 'Water/Pond.md')
    await move(TRELLIS, '90 Locked Shed/Trellis.md')
    // A move while Obsidian is closed: no line.
    await move(WELCOME, 'Home/Welcome.md')
    await mkdir(join(vault, JOURNALS), { recursive: true })
    await writeFile(
        join(vault, JOURNALS, '00000000000000aa.jsonl'),
        journalLine('10 Garden/Herb bed', '10 Garden/Herbs', LATER, 'folder') +
            journalLine(TRELLIS, '90 Locked Shed/Trellis.md', LATER)
    )
    await writeFile(
        join(vault, JOURNALS, '00000000000000bb.jsonl'),
        journalLine(POND, 'Water/Pond.md', LATER)
    )
    const queue = await tool.status()
    const publication = await tool.publish(
        { include: [], pair: [{ from: WELCOME, to: 'Home/Welcome.md' }], accept: [TRELLIS] },
        LATEST
    )
    return { queue, publication, after: await tool.status(), left: await resultOf(vault, copy) }
}

describe('parity of renames', () => {
    let fromTypeScript: Renames
    let fromRust: Renames

    beforeAll(async () => {
        fromTypeScript = await renames(typescriptTool)
        fromRust = await renames(rustTool)
    }, 120_000)

    test('both implementations give the same queues, plan and report', () => {
        expect(fromRust.queue).toBe(fromTypeScript.queue)
        expect(fromRust.publication).toEqual(fromTypeScript.publication)
        expect(fromRust.after).toBe(fromTypeScript.after)
    })

    test('both implementations leave the same content store, vault, storage and plans', () => {
        expect(fromRust.left).toEqual(fromTypeScript.left)
    })

    // The comparison must have something to compare. The expected values are stated by hand.
    test('the moves, the pairing and the forced removal happened', () => {
        const queue = JSON.parse(fromRust.queue) as Record<string, unknown>
        expect(queue['renamed']).toEqual([
            { from: THYME, to: '10 Garden/Herbs/Thyme.md' },
            { from: POND, to: 'Water/Pond.md' }
        ])
        expect(queue['pairings']).toEqual([{ from: WELCOME, to: 'Home/Welcome.md' }])
        expect(queue['missing']).toEqual([WELCOME])
        const plan = JSON.parse(fromRust.publication.plan) as Record<string, unknown>
        expect(plan['forcedRemove']).toEqual([TRELLIS])
        expect(plan['move']).toEqual([
            { from: THYME, to: '10 Garden/Herbs/Thyme.md' },
            { from: POND, to: 'Water/Pond.md' },
            { from: WELCOME, to: 'Home/Welcome.md' }
        ])
        const report = JSON.parse(fromRust.publication.report) as Record<string, string[]>
        expect(report['moved']).toEqual([
            `${THYME} -> 10 Garden/Herbs/Thyme.md`,
            `${POND} -> Water/Pond.md`,
            `${WELCOME} -> Home/Welcome.md`
        ])
        expect(report['forcedRemoved']).toEqual([TRELLIS])
        const after = JSON.parse(fromRust.after) as Record<string, unknown>
        expect(after['renamed']).toEqual([])
        expect(after['pairings']).toEqual([])
        expect(after['missing']).toEqual([])
        const store = fromRust.left.store
        expect(store['notes/Water/Pond.md']).toBeDefined()
        expect(store[`notes/${POND}`]).toBeUndefined()
        const entries = Object.entries(store)
            .filter(([name]) => name.startsWith('manifest/'))
            .map(([, text]) => JSON.parse(text) as { path: string; formerPaths: unknown[] })
        expect(
            Object.fromEntries(
                entries
                    .filter((entry) => entry.formerPaths.length > 0)
                    .map((entry) => [entry.path, entry.formerPaths])
            )
        ).toEqual({
            // The time of the line of a move, and the time of the run of a
            // pairing (R82).
            '10 Garden/Herbs/Thyme.md': [{ path: THYME, time: LATER }],
            'Home/Welcome.md': [{ path: WELCOME, time: LATEST }],
            'Water/Pond.md': [{ path: POND, time: LATER }]
        })
        expect(entries.map((entry) => entry.path)).not.toContain(TRELLIS)
        expect(store['renames.json']).toBeDefined()
    })
})

describe('parity of an empty queue', () => {
    test('both implementations write the empty queue of the canonical form', async () => {
        const queueOf = async (toolOf: (vault: string, copy: string) => Tool): Promise<string> => {
            await using stores = await makeTestStores()
            const vault = join(stores.root, 'vault')
            await mkdir(vault)
            const copy = await makeContentStoreCopy(stores)
            await writeFile(join(copy, 'configuration.json'), '{"denyList": []}')
            await git(copy, 'commit', '--quiet', '--all', '--message', 'An empty deny list')
            await sealHead(copy)
            await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
            return await toolOf(vault, copy).status()
        }

        const fromTypeScript = await queueOf(typescriptTool)

        expect(await queueOf(rustTool)).toBe(fromTypeScript)
        expect(fromTypeScript).toBe(
            '{\n  "behind": 0,\n  "changed": [],\n  "counts": {\n    "changed": 0,\n    "new": 0,\n    "toRemove": 0,\n    "unchanged": 0\n  },\n  "missing": [],\n  "movedEdited": [],\n  "new": [],\n  "olderThanPublished": [],\n  "pairings": [],\n  "proposals": [],\n  "renamed": [],\n  "technicalUpdates": [],\n  "toRemove": [],\n  "tooLarge": [],\n  "unchanged": [],\n  "unpublished": [],\n  "unpublishedUnderGuard": []\n}\n'
        )
    }, 120_000)
})

describe('parity of an empty plan', () => {
    test('both implementations store the same plan and change nothing', async () => {
        const fromTypeScript = await run(async (vault, copy) => {
            await plan(
                nodeDevice({
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
                    vault,
                    contentStore: copy,
                    attachmentStorage: storageOf(copy)
                }),
                { include: [] }
            )
        }, [])
        const fromRust = await run(async (vault, copy) => {
            const planned = await runRustProgram(program, [
                'plan',
                '--vault',
                vault,
                '--content-store',
                copy
            ])
            expect(planned.exitCode).toBe(0)
        }, [])

        expect(fromRust).toEqual(fromTypeScript)
        expect(fromRust.plans).toEqual([
            '{\n  "plan": {\n    "edits": [],\n    "forcedRemove": [],\n    "guardedAttachments": [],\n    "move": [],\n    "publish": [],\n    "remove": [],\n    "update": []\n  },\n  "selection": {\n    "accept": [],\n    "hold": [],\n    "include": [],\n    "pair": [],\n    "remove": []\n  },\n  "state": {\n    "configuration": "sha256:e06bbfc5161c72405ce2776eab77bc0001e63cdfc935e664fe5e8be0d98b9a12",\n    "journals": "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",\n    "manifest": "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",\n    "notes": [],\n    "renames": "none"\n  }\n}\n'
        ])
    }, 120_000)
})

describe('parity of the guards', () => {
    // A note that one implementation refuses and the other publishes is the
    // worst difference that the two can have.
    test('both implementations refuse the same notes, and publish none of them', async () => {
        const refused = [...Object.keys(REFUSED), ...REFUSED_PATHS]
        const outcome = async (
            implementation: Implementation
        ): Promise<Record<string, boolean>> => {
            await using stores = await makeTestStores()
            const vault = await copyFixtureVault(stores)
            const copy = await makeContentStoreCopy(stores)
            await craft(vault)
            const outcomes: Record<string, boolean> = {}
            for (const path of refused) {
                try {
                    await implementation(vault, copy, [path])
                    outcomes[path] = true
                } catch {
                    outcomes[path] = false
                }
            }
            // A note that cannot be read stops the plan of that note, and of every other note.
            await writeFile(join(vault, NOT_UTF8), Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]))
            for (const path of [NOT_UTF8, 'Welcome.md']) {
                try {
                    await implementation(vault, copy, [path])
                    outcomes[`${path}, with a note that cannot be read`] = true
                } catch {
                    outcomes[`${path}, with a note that cannot be read`] = false
                }
            }
            // Nothing of a refused note reached the content store.
            expect(Object.keys(await filesOf(copy))).toEqual(['configuration.json'])
            return outcomes
        }
        const rustOrThrow: Implementation = async (vault, copy, include) => {
            const planned = await runRustProgram(program, [
                'plan',
                '--vault',
                vault,
                '--content-store',
                copy,
                ...include.map((path) => `--include=${path}`)
            ])
            if (planned.exitCode !== 0) {
                throw new Error(planned.stderr)
            }
        }
        const typescriptPlan: Implementation = async (vault, copy, include) => {
            await plan(
                nodeDevice({
                    noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
                    vault,
                    contentStore: copy,
                    attachmentStorage: storageOf(copy)
                }),
                { include }
            )
        }

        const fromTypeScript = await outcome(typescriptPlan)
        const fromRust = await outcome(rustOrThrow)

        expect(fromRust).toEqual(fromTypeScript)
        expect(Object.values(fromTypeScript)).toEqual(
            [...refused, NOT_UTF8, 'Welcome.md'].map(() => false)
        )
    }, 120_000)
})

// Issue 120: a held note still lists an image that came under a guard. Both
// implementations delete it from the attachment storage and write the same
// withdrawn.json into the content store, so every deployment deletes it from
// the object storage of the host.
describe('parity of the withdrawn keys', () => {
    async function withdrawStory(toolOf: (vault: string, copy: string) => Tool): Promise<Result> {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const tool = toolOf(vault, copy)
        await tool.publish({ include: [PLAN] }, TIME)
        await rename(join(vault, IMAGE), join(vault, '90 Locked Shed', 'garden-plan.png'))
        await tool.publish({ include: [], hold: [PLAN], accept: [PLAN] }, LATER)
        return await resultOf(vault, copy)
    }

    test('both implementations write the same withdrawn.json, with the key only', async () => {
        const fromTypeScript = await withdrawStory(typescriptTool)
        const fromRust = await withdrawStory(rustTool)

        expect(fromRust.store).toEqual(fromTypeScript.store)
        expect(fromRust.storage).toEqual(fromTypeScript.storage)
        expect(fromTypeScript.store['withdrawn.json']).toBe(
            `{\n  "keys": [\n    "${IMAGE_KEY}"\n  ]\n}\n`
        )
        expect(fromTypeScript.storage).toEqual({})
    }, 240_000)

    // Issue 160: an entry that an older version wrote lists a canvas, which
    // is no attachment now. Both implementations delete it from the
    // attachment storage and write its key into withdrawn.json, whether the
    // note is held, updated or unpublished in that first publication.
    const EMBED = '50 Field guide/Embeds/Embed of a canvas.md'
    const CANVAS = '50 Field guide/Bed layout.canvas'
    const CANVAS_KEY = 'fd4bd178fbad7f98a3c17cf6c3b96409a06b46f284a6f8c11aa48faebdc7dad6'

    async function canvasStory(
        toolOf: (vault: string, copy: string) => Tool,
        way: 'held' | 'updated' | 'unpublished'
    ): Promise<Result & { status: string }> {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const tool = toolOf(vault, copy)
        await tool.publish({ include: [EMBED] }, TIME)
        const folder = join(copy, 'manifest')
        for (const name of await readdir(folder)) {
            const text = await Bun.file(join(folder, name)).text()
            await writeFile(
                join(folder, name),
                text.replace(
                    '"attachments": [],',
                    `"attachments": [
    {
      "hash": "sha256:${CANVAS_KEY}",
      "link": "Bed layout.canvas",
      "path": "${CANVAS}",
      "size": 206
    }
  ],`
                )
            )
        }
        await git(copy, 'add', '--all')
        await git(copy, 'commit', '--quiet', '--message', 'An entry of an older version')
        await sealHead(copy)
        await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
        await writeFile(
            join(storageOf(copy), CANVAS_KEY),
            await Bun.file(join(vault, CANVAS)).bytes()
        )
        const queue = await tool.status()
        if (way === 'held') {
            await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
        } else if (way === 'updated') {
            // The update drops the canvas, and the plan still names the entry
            // in guardedAttachments, as for a file under a guard.
            await tool.publish({ include: [], accept: [EMBED] }, LATER)
        } else {
            await tool.unpublish([EMBED], LATER)
        }
        return { ...(await resultOf(vault, copy)), status: queue }
    }

    test.each(['held', 'updated', 'unpublished'] as const)(
        'both implementations withdraw the canvas of an older entry whose note is %s',
        async (way) => {
            const fromTypeScript = await canvasStory(typescriptTool, way)
            const fromRust = await canvasStory(rustTool, way)

            expect(fromRust.status).toEqual(fromTypeScript.status)
            expect(fromRust.store).toEqual(fromTypeScript.store)
            expect(fromRust.storage).toEqual(fromTypeScript.storage)
            expect(fromTypeScript.store['withdrawn.json']).toBe(
                `{
  "keys": [
    "${CANVAS_KEY}"
  ]
}
`
            )
            expect(fromTypeScript.storage).toEqual({})
            expect(JSON.parse(fromTypeScript.status)).toMatchObject({
                technicalUpdates: [EMBED]
            })
            // Only a held entry, until its update, still names the canvas: an
            // unpublished entry keeps the paths of its note only (issue 224).
            const naming = Object.entries(fromTypeScript.store).filter(
                ([path, text]) => path.startsWith('manifest/') && text.includes(CANVAS)
            )
            expect(naming.length).toBe(way === 'held' ? 1 : 0)
        },
        240_000
    )

    // The scenarios of the review of issue 160 (canvas-attacks.spec.ts), in
    // both implementations. Each compares the queue before and after the
    // runs, the content store and the attachment folder.
    const SECOND = '10 Garden/Compost basics.md'
    const MOVED = '50 Field guide/Embed of a canvas.md'

    type Sequence = (tool: Tool, vault: string, copy: string) => Promise<void>

    const SEQUENCES: Record<string, { notes: string[]; runs: Sequence }> = {
        'the canvas file was deleted from the vault before the run': {
            notes: [EMBED],
            runs: async (tool, vault) => {
                await rm(join(vault, CANVAS))
                await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
            }
        },
        'the canvas file was renamed in the vault to a name that is no canvas': {
            notes: [EMBED],
            runs: async (tool, vault) => {
                await rename(join(vault, CANVAS), join(vault, '50 Field guide/Bed layout.json'))
                await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
            }
        },
        'two notes list the canvas, one is updated and one is held': {
            notes: [SECOND, EMBED],
            runs: async (tool) => {
                await tool.publish(
                    { include: [], hold: [SECOND], accept: [SECOND, EMBED].sort() },
                    LATER
                )
            }
        },
        'three runs: held, held again with the file put back in the folder, then updated': {
            notes: [EMBED],
            runs: async (tool, vault, copy) => {
                await tool.publish({ include: [], hold: [EMBED], accept: [EMBED] }, LATER)
                await writeFile(
                    join(storageOf(copy), CANVAS_KEY),
                    await Bun.file(join(vault, CANVAS)).bytes()
                )
                await tool.publish(
                    { include: [SECOND], hold: [EMBED], accept: [EMBED] },
                    '2031-04-03T09:00:00Z'
                )
                await tool.publish({ include: [], accept: [EMBED] }, '2031-04-04T09:00:00Z')
            }
        },
        'the held note is moved in the first run': {
            notes: [EMBED],
            runs: async (tool, vault) => {
                await rename(join(vault, EMBED), join(vault, MOVED))
                await tool.publish(
                    { include: [], pair: [{ from: EMBED, to: MOVED }], accept: [MOVED] },
                    LATER
                )
            }
        }
    }

    async function sequenceStory(
        toolOf: (vault: string, copy: string) => Tool,
        name: string
    ): Promise<Result & { before: string; after: string }> {
        const sequence = SEQUENCES[name]
        if (sequence === undefined) {
            throw new Error(`no sequence ${name}`)
        }
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const tool = toolOf(vault, copy)
        await tool.publish({ include: [...sequence.notes].sort() }, TIME)
        const folder = join(copy, 'manifest')
        for (const file of await readdir(folder)) {
            const text = await Bun.file(join(folder, file)).text()
            await writeFile(
                join(folder, file),
                text.replace(
                    '"attachments": [],',
                    `"attachments": [{ "hash": "sha256:${CANVAS_KEY}", "link": "Bed layout.canvas", "path": "${CANVAS}", "size": 206 }],`
                )
            )
        }
        await git(copy, 'add', '--all')
        await git(copy, 'commit', '--quiet', '--message', 'Entries of an older version')
        await sealHead(copy)
        await git(copy, 'push', '--quiet', 'origin', 'HEAD:main')
        await writeFile(
            join(storageOf(copy), CANVAS_KEY),
            await Bun.file(join(vault, CANVAS)).bytes()
        )
        const before = await tool.status()
        await sequence.runs(tool, vault, copy)
        const after = await tool.status()
        return { ...(await resultOf(vault, copy)), before, after }
    }

    test.each(Object.keys(SEQUENCES))(
        'both implementations withdraw the canvas of an older entry: %s',
        async (name) => {
            const fromTypeScript = await sequenceStory(typescriptTool, name)
            const fromRust = await sequenceStory(rustTool, name)

            expect(fromRust.before).toEqual(fromTypeScript.before)
            expect(fromRust.after).toEqual(fromTypeScript.after)
            expect(fromRust.store).toEqual(fromTypeScript.store)
            expect(fromRust.storage).toEqual(fromTypeScript.storage)
            expect(fromTypeScript.store['withdrawn.json']).toBe(
                `{\n  "keys": [\n    "${CANVAS_KEY}"\n  ]\n}\n`
            )
            expect(fromTypeScript.storage).toEqual({})
        },
        480_000
    )
})

// A run that stops halfway (issue 36): each implementation must put back what
// the other one left, and see the lock of the other one. One implementation
// stops after its commit, before its push, as after a power cut; the other one
// sees its lock, removes it, puts the copy back and publishes the same
// selection. Both crossings must leave the same files, and the same files as
// a run that never stopped.
describe('parity of a publication that stops halfway', () => {
    const FIRST = ['Welcome.md', '10 Garden/Bean trellis.md']
    const SECOND = ['10 Garden/Frost dates explained.md', '10 Garden/Garden plan.md']
    const EDITED = '10 Garden/Bean trellis.md'

    type Stopper = 'typescript' | 'rust' | 'none'

    /** What the second implementation said while the lock of the first one was there. */
    interface Crossing extends Result {
        lockedPlan: string
        unlocked: string
    }

    async function crossing(stopper: Stopper): Promise<Crossing> {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore: copy,
            attachmentStorage: storageOf(copy)
        })
        const run = { time: TIME, device: DEVICE, face: 'command-line' } as const
        const first = await plan(device, { include: FIRST })
        await publish(device, first.id, run)
        await writeFile(
            join(vault, EDITED),
            `${await Bun.file(join(vault, EDITED)).text()}\nMore\n`
        )
        const later = { ...run, time: '2031-04-02T09:00:00Z' }
        const places = ['--vault', vault, '--content-store', copy]
        const include = SECOND.flatMap((path) => ['--include', path])
        let lockedPlan = ''
        let unlocked = ''
        if (stopper === 'typescript') {
            const planned = await plan(device, { include: SECOND })
            const stopped = crashingStore(device.store, copy, 'commit')
            void publish({ ...device, store: stopped.store }, planned.id, later)
            await stopped.reached
            lockedPlan = (await runRustProgram(program, ['plan', ...places, ...include])).stderr
            unlocked = new TextDecoder().decode(
                (await runRustProgram(program, ['unlock', '--content-store', copy])).stdout
            )
            await rust(vault, copy, SECOND, later.time)
        } else if (stopper === 'rust') {
            const planned = await runRustProgram(program, ['plan', ...places, ...include])
            const { id } = JSON.parse(new TextDecoder().decode(planned.stdout)) as { id: string }
            const stopped = await runRustProgram(
                program,
                [
                    'publish',
                    ...places,
                    '--attachment-storage',
                    storageOf(copy),
                    '--no-deploy',
                    '--plan',
                    id,
                    '--time',
                    later.time
                ],
                { DSEBASTIEN_VAULT_PUBLISH_TEST_CRASH: 'commit' }
            )
            expect(stopped.exitCode).not.toBe(0)
            lockedPlan = await rejectionOf(plan(device, { include: SECOND }))
            unlocked = String(await unlock(device))
            await typescript(vault, copy, SECOND, later.time)
        } else {
            await typescript(vault, copy, SECOND, later.time)
        }
        return { ...(await resultOf(vault, copy)), lockedPlan, unlocked }
    }

    test('each implementation sees the lock of the other, puts its run back and publishes the same files', async () => {
        const stoppedInTypeScript = await crossing('typescript')
        const stoppedInRust = await crossing('rust')
        const neverStopped = await crossing('none')

        expect(stoppedInTypeScript.lockedPlan).toContain('unlock')
        expect(stoppedInRust.lockedPlan).toContain('unlock')
        expect(stoppedInTypeScript.unlocked).toBe('{\n  "removed": true\n}\n')
        expect(stoppedInRust.unlocked).toBe('true')
        for (const crossed of [stoppedInTypeScript, stoppedInRust]) {
            expect(crossed.store).toEqual(neverStopped.store)
            expect(crossed.vault).toEqual(neverStopped.vault)
            expect(crossed.storage).toEqual(neverStopped.storage)
        }
        // The comparison has something to compare: the notes of both runs.
        expect(Object.keys(neverStopped.store).filter((path) => path.startsWith('notes/'))).toEqual(
            [...FIRST, ...SECOND].map((path) => `notes/${path}`).sort()
        )
        expect(Object.keys(neverStopped.storage)).toEqual([IMAGE_KEY])
    }, 120_000)
})

// The publication of a canvas (R129, issue 161) in both implementations: the
// cleaned canvas with its withheld cards, the entry, the lists of the plan,
// a canvas that is not JSON, a technical update after an unpublish, a
// takedown and a forced removal. Every step compares the queue, the plan,
// its lists, the report, the content store, the vault and the attachments.
describe('parity of a canvas', () => {
    const BOARD = 'Boards/Beds board.canvas'
    const SMALL = 'Boards/Small board.canvas'
    const BROKEN = 'Boards/Broken.canvas'
    const COMPOST = '10 Garden/Compost basics.md'
    const DRAFT = '10 Garden/Winter plan (draft).md'
    const node = (id: string, extra: Record<string, unknown>): Record<string, unknown> => ({
        id,
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        ...extra
    })
    const BOARD_TEXT = `${JSON.stringify({
        nodes: [
            node('g1', {
                type: 'group',
                label: 'North bed',
                background: '90 Locked Shed/Attachments/shed-key.png'
            }),
            node('t1', {
                type: 'text',
                text: 'Turn the [[Compost basics]].\r\nSee ![[garden-plan.png]] and [[Winter plan (draft)]].'
            }),
            node('f1', { type: 'file', file: COMPOST, subpath: '#Compost basics' }),
            node('f2', { type: 'file', file: DRAFT, subpath: '#A heading', color: '5' }),
            node('f3', { type: 'file', file: '90 Locked Shed/Greenhouse alarm code.md' }),
            node('f4', { type: 'file', file: '10 Garden/Neighbour dispute.md' }),
            node('f5', { type: 'file', file: 'Attachments/garden-plan.png' }),
            node('f6', { type: 'file', file: SMALL }),
            node('f7', { type: 'file', file: 'Attachments/none.png' }),
            node('p1', { type: 'mindmap', file: DRAFT }),
            node('l1', { type: 'link', url: 'https://example.org/beds', extra: DRAFT })
        ],
        edges: [
            {
                id: 'e1',
                fromNode: 't1',
                toNode: 'f2',
                label: 'later',
                fromSide: 'right',
                toEnd: 'arrow'
            },
            { id: 'e2', fromNode: 't1', toNode: 'p1' }
        ],
        pluginData: DRAFT
    })}\n`

    async function story(toolOf: (vault: string, copy: string) => Tool): Promise<unknown[]> {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await mkdir(join(vault, 'Boards'), { recursive: true })
        await writeFile(join(vault, BOARD), BOARD_TEXT)
        await writeFile(join(vault, SMALL), '{"nodes":[],"edges":[]}')
        await writeFile(join(vault, BROKEN), '{"nodes": [{"id": "a"')
        const tool = toolOf(vault, copy)
        const steps: unknown[] = [await tool.status()]
        const record = async (step: unknown): Promise<void> => {
            steps.push(step, await tool.status(), await resultOf(vault, copy))
        }
        // The board, the small board and the broken one, with one note of a card.
        await record(await tool.publish({ include: [BOARD, BROKEN, COMPOST, SMALL] }, TIME))
        // The note of a card leaves: the board is a technical update.
        await record(await tool.unpublish([COMPOST], LATER))
        await record(await tool.publish({ include: [] }, '2031-04-03T09:00:00Z'))
        // The small board moves into a folder of the deny list: a forced removal.
        await rename(join(vault, SMALL), join(vault, '90 Locked Shed', 'Small board.canvas'))
        await record(await tool.publish({ include: [], accept: [SMALL] }, '2031-04-04T09:00:00Z'))
        await record(await tool.takedown([BOARD], '2031-04-05T09:00:00Z'))
        return steps
    }

    test('both implementations publish, update and remove a canvas in the same way', async () => {
        const fromTypeScript = await story(typescriptTool)
        const fromRust = await story(rustTool)

        expect(fromRust.length).toBe(fromTypeScript.length)
        for (const [index, step] of fromTypeScript.entries()) {
            expect(fromRust[index], `step ${String(index)}`).toEqual(step)
        }
        // The comparison has something to compare: the cleaned board of the
        // first publication, with its withheld cards.
        const first = fromTypeScript[3] as Result
        const cleaned = first.store[`canvases/${BOARD}`] ?? ''
        expect(cleaned).toContain('"type": "withheld"')
        for (const secret of [
            'Winter plan (draft).md',
            'A heading',
            'Greenhouse',
            'Neighbour',
            'mindmap',
            'shed-key',
            'none.png'
        ]) {
            expect(cleaned).not.toContain(secret)
        }
        expect(Object.keys(first.store).filter((path) => path.startsWith('canvases/'))).toEqual([
            `canvases/${BOARD}`,
            `canvases/${SMALL}`
        ])
    }, 480_000)
})
