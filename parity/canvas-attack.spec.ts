import { beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
    copyFixtureVault,
    FIXTURE_NOTE_TYPES,
    makeContentStoreCopy,
    makeTestStores
} from '@dsebastien-website/testing'
import { toCanonicalJson } from '../apps/plugin/src/publishing/canonical.ts'
import { fileNoteTypes, nodeDevice } from '../apps/plugin/src/publishing/node/device.ts'
import { plan, publish, takedown, unpublish } from '../apps/plugin/src/publishing/tool.ts'
import { bothSidesAtOnce, buildRustProgram, runRustProgram } from './harness.ts'

// The attack review of issue 161: the same hostile canvases through both
// implementations. The two content stores must hold the same bytes, and no
// secret of a note that is not published or under a guard.

setDefaultTimeout(600_000)

const DEVICE = 'garden-shed'
const TIME = '2031-04-01T08:00:00Z'
const LATER = '2031-04-02T08:00:00Z'
const COMPOST = '10 Garden/Compost basics.md'
const DRAFT = '10 Garden/Winter plan (draft).md'
const HIDDEN = 'Hidden heading of the draft'

let program: string

beforeAll(async () => {
    program = await buildRustProgram()
}, 600_000)

const base = '"x":0,"y":0,"width":1,"height":1'
const textNode = (id: string, text: string, extra = ''): string =>
    `{"id":"${id}","type":"text","text":${JSON.stringify(text)},${base}${extra}}`
const canvas = (nodes: string, edges = ''): string => `{"nodes":[${nodes}],"edges":[${edges}]}`
const number = (value: string): string =>
    `{"nodes":[{"id":"a","type":"text","text":"","x":${value},"y":0,"width":1,"height":1}]}`

/** Every canvas of the attack, by its vault path. A text, or the bytes of a file. */
function canvases(): Record<string, string | Uint8Array> {
    const files: Record<string, string | Uint8Array> = {
        'Atk/numbers a.canvas': canvas(
            `{"id":"a","type":"text","text":"n","x":1e2,"y":1.0,"width":1E+2,"height":-0.0}`
        ),
        'Atk/numbers b.canvas': number('15e-1'),
        'Atk/numbers c.canvas': number('1.5e1'),
        'Atk/numbers d.canvas': number('100e-2'),
        'Atk/numbers e.canvas': number('1e-400'),
        'Atk/numbers f.canvas': number('1e400'),
        'Atk/numbers g.canvas': number('9007199254740991'),
        'Atk/numbers h.canvas': number('9007199254740992'),
        'Atk/numbers i.canvas': number('-9007199254740991'),
        'Atk/numbers j.canvas': number('12345678901234567890'),
        'Atk/numbers k.canvas': number('0.1e1'),
        'Atk/numbers l.canvas': number('0.30000000000000004'),
        'Atk/numbers m.canvas': number('1.0000000000000000000000000001'),
        'Atk/numbers n.canvas': number('-0'),
        'Atk/numbers o.canvas': number('1E400'),
        'Atk/numbers p.canvas': number('0e999999999999'),
        'Atk/numbers q.canvas': number('5e-324'),
        'Atk/numbers r.canvas': number('1e0'),
        'Atk/text a.canvas': canvas(
            textNode('a', 'a\r\nb\rc\r\r\nd    \u0000 \u007f \u0085 😀 é ́ ﻿')
        ),
        'Atk/text b.canvas': `{"nodes":[{"id":"a\\ud800","type":"text","text":"","${base.replaceAll('"', '')}":0}]}`,
        'Atk/text c.canvas': `{"nodes":[{"id":"a","type":"text","text":"\\udc00 lone",${base}}]}`,
        'Atk/text d.canvas': `{"nodes":[{"id":"a","type":"text","text":"\\ud83d\\ude00 \\u00e9 \\/ \\b\\f\\t",${base}}]}`,
        'Atk/dup a.canvas': `{"nodes":[],"nodes":[]}`,
        'Atk/dup b.canvas': `{"nodes":[{"id":"a","id":"b","type":"text","text":"",${base}}]}`,
        'Atk/dup c.canvas': `{"nodes":[{"id":"a","type":"text","text":"","text":"x",${base}}]}`,
        'Atk/dup d.canvas': `{"nodes":[{"id":"a","type":"text","text":"",${base}},{"id":"a","type":"text","text":"2",${base}}],"edges":[{"id":"e","fromNode":"a","toNode":"a"}]}`,
        'Atk/dup e.canvas': `{"__proto__":1,"__proto__":2,"nodes":[]}`,
        'Atk/dup f.canvas': `{"nodes":[{"id":"a","type":"text","text":"",${base},"__proto__":{"x":1}}]}`,
        'Atk/dup g.canvas': `{"nodes":[{"id":"a","type":"text","text":"",${base},"constructor":{"x":1},"__proto__":3}],"constructor":1}`,
        'Atk/odd a.canvas': '[]',
        'Atk/odd b.canvas': 'null',
        'Atk/odd c.canvas': '"x"',
        'Atk/odd d.canvas': '',
        'Atk/odd e.canvas': '   ',
        'Atk/odd f.canvas': '{}',
        'Atk/odd g.canvas': '{"nodes":{}}',
        'Atk/odd h.canvas': '{"edges":null}',
        'Atk/odd i.canvas': `{"nodes":[],"edges":[{"id":"e","fromNode":"a","toNode":"b","fromSide":"TOP"}]}`,
        'Atk/odd j.canvas': `{"nodes":[${textNode('a', '')},${textNode('b', '')}],"edges":[{"id":"e","fromNode":"a","toNode":"b","fromEnd":"none","toEnd":"arrow","label":"l","color":"#ff0000"}]}`,
        'Atk/odd k.canvas': `{"nodes":[{"id":"a","type":"group","label":"g","background":"x.png","backgroundStyle":"cover",${base}}]}`,
        'Atk/odd l.canvas': `{"nodes":[{"id":"a","type":"link","url":"https://example.org/${'é'.repeat(3)}?a=1&b=<>",${base},"color":"3"}]}`,
        'Atk/odd m.canvas': `{"nodes":[{"id":"a","type":"file","file":"Attachments/garden-plan.png","subpath":"#x","color":"1",${base}}]}`,
        'Atk/odd n.canvas': `{"nodes":[{"id":"a","type":"file","file":"Attachments/garden-plan.png",${base},"subpath":null}]}`,
        'Atk/odd o.canvas': `{"nodes":[{"id":"a","type":"text","text":"x",${base},"color":5}]}`,
        'Atk/odd p.canvas': `{"nodes":[{"id":"a","type":"text","text":"x",${base},"color":"é\\u0001"}]}`,
        'Atk/deep a.canvas': `{"nodes":[],"plugin":${'['.repeat(63)}${']'.repeat(63)}}`,
        'Atk/deep b.canvas': `{"nodes":[],"plugin":${'['.repeat(70)}${']'.repeat(70)}}`,
        'Atk/deep c.canvas': `{"nodes":[],"plugin":${'['.repeat(100000)}${']'.repeat(100000)}}`,
        'Atk/big.canvas': canvas(textNode('a', 'word '.repeat(600_000))),
        'Atk/many.canvas': canvas(
            Array.from({ length: 5000 }, (_, i) => textNode(`n${String(i)}`, `t${String(i)}`)).join(
                ','
            )
        ),
        'Atk/text e.canvas': canvas(
            textNode(
                'a',
                `[[Winter plan (draft)#${HIDDEN}]] ![[Compost basics]] [[Garden plan|x]] ![[garden-plan.png]] ![[shed-key.png]] [[Greenhouse alarm code]] [[../10 Garden/Neighbour dispute]] [[Compost basics#^b]]`
            )
        ),
        'Atk/cards a.canvas': canvas(
            [
                COMPOST,
                DRAFT,
                COMPOST.toLowerCase(),
                `./${COMPOST}`,
                `${COMPOST} `,
                COMPOST.replaceAll('/', '\\'),
                '10 Garden/Café.md',
                '10 Garden/Café.md',
                '90 Locked Shed/Greenhouse alarm code.md',
                '90 Locked Shed/Attachments/shed-key.png',
                '10 Garden/Neighbour dispute.md',
                'Attachments/garden-plan.png',
                'Atk/odd j.canvas',
                'Atk/cards a.canvas',
                'Atk/cards b.canvas'
            ]
                .map((file, i) =>
                    JSON.stringify({
                        id: `f${String(i)}`,
                        type: 'file',
                        file,
                        subpath: `#${HIDDEN}`,
                        x: i,
                        y: 0,
                        width: 1,
                        height: 1
                    })
                )
                .join(',')
        ),
        'Atk/cards b.canvas': canvas(
            '{"id":"a","type":"file","file":"Atk/cards a.canvas","x":0,"y":0,"width":1,"height":1}'
        ),
        'Atk/book.canvas.md': '# A note with a canvas name\n',
        'Atk/book.canvas': canvas(textNode('a', 'held: a note keeps the address')),
        'Atk/Upper.CANVAS': canvas(textNode('a', 'UPPER')),
        'Atk/folder.canvas/inside.md': '# Inside\n'
    }
    files['Atk/bom.canvas'] = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('{}')])
    files['Atk/crlf.canvas'] = '{\r\n"nodes":[\r\n' + textNode('a', 'x') + '\r\n]\r\n}\r\n'
    files['Atk/invalid utf8.canvas'] = new Uint8Array([0x7b, 0xff, 0x7d])
    files['Atk/utf16.canvas'] = new Uint8Array([0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00])
    return files
}

interface Outcome {
    /** The files of the content store, by path, with their text; the git folder aside. */
    store: Record<string, string>
    plans: string[]
    exit: string[]
}

type Tool = (
    vault: string,
    copy: string,
    include: readonly string[],
    time: string
) => Promise<{ plan: string }>

const storageOf = (copy: string): string => join(dirname(copy), 'attachment-storage')

const viaTypeScript: Tool = async (vault, copy, include, time) => {
    const device = nodeDevice({
        noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
        vault,
        contentStore: copy,
        attachmentStorage: storageOf(copy)
    })
    const planned = await plan(device, { include })
    await publish(device, planned.id, { time, device: DEVICE, face: 'command-line' })
    return {
        plan: toCanonicalJson({
            plan: planned.plan,
            withheldCards: planned.withheldCards,
            held: planned.heldCanvases.map((one) => one.path)
        })
    }
}

const viaRust: Tool = async (vault, copy, include, time) => {
    const places = ['--vault', vault, '--content-store', copy]
    const planned = await runRustProgram(program, [
        'plan',
        ...places,
        ...include.map((path) => `--include=${path}`)
    ])
    const record = JSON.parse(new TextDecoder().decode(planned.stdout)) as {
        id: string
        plan: never
        withheldCards: never
        heldCanvases: { path: string }[]
    }
    const published = await runRustProgram(program, [
        'publish',
        ...places,
        '--attachment-storage',
        storageOf(copy),
        '--no-deploy',
        '--plan',
        record.id,
        '--time',
        time,
        '--device',
        DEVICE
    ])
    expect(published.exitCode, published.stderr).toBe(0)
    return {
        plan: toCanonicalJson({
            plan: record.plan,
            withheldCards: record.withheldCards,
            held: record.heldCanvases.map((one) => one.path)
        })
    }
}

async function storeOf(copy: string): Promise<Record<string, string>> {
    const found: Record<string, string> = {}
    for (const entry of await readdir(copy, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name)
        const name = path.slice(copy.length + 1).replaceAll('\\', '/')
        if (entry.isFile() && !name.startsWith('.git/')) {
            found[name] = await readFile(path, 'utf8')
        }
    }
    return found
}

async function writeAttackVault(vault: string): Promise<void> {
    for (const [path, content] of Object.entries(canvases())) {
        await mkdir(dirname(join(vault, path)), { recursive: true })
        await writeFile(join(vault, path), content)
    }
}

async function story(tool: Tool, extra: (vault: string, copy: string) => Promise<void>) {
    await using stores = await makeTestStores()
    const vault = await copyFixtureVault(stores)
    const copy = await makeContentStoreCopy(stores)
    await writeAttackVault(vault)
    const outcome: Outcome = { store: {}, plans: [], exit: [] }
    const paths = Object.keys(canvases()).filter((path) => path.endsWith('.canvas'))
    const first = await tool(vault, copy, [...paths, COMPOST], TIME)
    outcome.plans.push(first.plan)
    await extra(vault, copy)
    outcome.store = await storeOf(copy)
    return outcome
}

describe.concurrent('parity of hostile canvases', () => {
    test('both implementations hold the same canvases and write the same bytes', async () => {
        const [ts, rs] = await bothSidesAtOnce(
            () => story(viaTypeScript, async () => {}),
            () => story(viaRust, async () => {})
        )

        expect(rs.plans).toEqual(ts.plans)
        expect(Object.keys(rs.store).sort()).toEqual(Object.keys(ts.store).sort())
        for (const [name, text] of Object.entries(ts.store)) {
            expect(rs.store[name], name).toBe(text)
        }
        const stored = Object.entries(ts.store).filter(
            ([name]) => name.startsWith('canvases/') && !name.endsWith('text e.canvas')
        )
        expect(stored.length).toBeGreaterThan(5)
        // No secret anywhere in the store: not in a canvas, not in an entry
        // (the entry of a text card may name a note that is not published: it
        // is checked on its own, below).
        for (const [name, text] of stored) {
            for (const secret of [
                'Greenhouse',
                'Neighbour',
                'shed-key',
                'Winter plan',
                '__proto__'
            ]) {
                expect(text, `${name} ${secret}`).not.toContain(secret)
            }
        }
        const entries = Object.entries(ts.store).filter(([name]) => name.startsWith('manifest/'))
        for (const [name, text] of entries) {
            if (text.includes('"path": "Atk/')) {
                for (const secret of ['Greenhouse', 'Neighbour', 'shed-key']) {
                    expect(text, `${name} ${secret}`).not.toContain(secret)
                }
            }
        }
        expect(Object.keys(ts.store).some((name) => name.includes('Upper.CANVAS'))).toBe(false)
        expect(Object.keys(ts.store).some((name) => name.includes('book.canvas'))).toBe(false)
    })
})

describe.concurrent('parity of the order of time', () => {
    const run = async (
        tool: Tool,
        step: (device: ReturnType<typeof nodeDevice>, vault: string) => Promise<void>
    ): Promise<Record<string, string>> => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await mkdir(join(vault, 'Atk'), { recursive: true })
        await writeFile(
            join(vault, 'Atk/c.canvas'),
            canvas(
                `{"id":"f","type":"file","file":"${COMPOST}","subpath":"#${HIDDEN}",${base}},` +
                    textNode('t', 'words')
            )
        )
        await tool(vault, copy, ['Atk/c.canvas', COMPOST], TIME)
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore: copy,
            attachmentStorage: storageOf(copy)
        })
        if (tool === viaTypeScript) {
            await step(device, vault)
        } else {
            await step(device, vault)
        }
        return await storeOf(copy)
    }

    test('an unpublish of the note leaves no heading of it in the stored canvas', async () => {
        const unpub = async (device: ReturnType<typeof nodeDevice>): Promise<void> => {
            await unpublish(device, [COMPOST], {
                time: LATER,
                device: DEVICE,
                face: 'command-line'
            })
        }
        const [ts, rs] = await bothSidesAtOnce(
            () => run(viaTypeScript, unpub),
            () => run(viaRust, unpub)
        )
        expect(Object.keys(rs).sort()).toEqual(Object.keys(ts).sort())
        const board = ts['canvases/Atk/c.canvas'] ?? ''
        expect(board).not.toContain(HIDDEN)
    })

    test('a takedown of the note leaves no heading of it in the stored canvas', async () => {
        const down = async (device: ReturnType<typeof nodeDevice>): Promise<void> => {
            await takedown(device, [COMPOST], { time: LATER, device: DEVICE, face: 'command-line' })
        }
        const ts = await run(viaTypeScript, down)
        expect(ts['canvases/Atk/c.canvas'] ?? '').not.toContain(HIDDEN)
    })

    test('a rename of the note into a guarded folder (a forced removal)', async () => {
        const moveIt = async (
            device: ReturnType<typeof nodeDevice>,
            vault: string
        ): Promise<void> => {
            await rename(join(vault, COMPOST), join(vault, '90 Locked Shed', 'Compost basics.md'))
            const planned = await plan(device, { include: [], accept: [COMPOST] })
            await publish(device, planned.id, { time: LATER, device: DEVICE, face: 'command-line' })
        }
        const ts = await run(viaTypeScript, moveIt)
        expect(ts['canvases/Atk/c.canvas'] ?? '').not.toContain(HIDDEN)
    })
})

describe.concurrent('what the hostile canvases give', () => {
    test('the shared plan holds the canvases that the rules hold, and publishes the others', async () => {
        const ts = await story(viaTypeScript, async () => {})
        const record = JSON.parse(ts.plans[0] ?? '{}') as {
            held: string[]
            plan: { publish: string[] }
        }
        expect(record.held).toContain('Atk/book.canvas')
        expect(record.held).toContain('Atk/odd d.canvas')
        expect(record.held).toContain('Atk/numbers f.canvas')
        expect(record.held).not.toContain('Atk/numbers a.canvas')
        expect(record.held).not.toContain('Atk/odd j.canvas')
    })
})

describe.concurrent('parity of link cards and of the rewrite after a removal', () => {
    const urls = [
        'https://example.org/a',
        'HTTP://example.org',
        'Https://example.org',
        ' https://example.org',
        'https://example.org ',
        'https://exa\tmple.org',
        'https://exa\nmple.org',
        'https://exa\u0000mple.org',
        'https://exa\u0085mple.org',
        'https://exa\u00a0mple.org',
        'https://exa\u2028mple.org',
        'https://exa\u007fmple.org',
        'http:/x',
        'http:x',
        '//host/x',
        'http://',
        'https://',
        'https://user:pass@host.example/x',
        'https://example.org/\u00e9\ud83d\ude00',
        `https://example.org/${'a'.repeat(100_000)}`,
        'obsidian://open?file=Greenhouse',
        'file:///x'
    ]
    const nodes = urls
        .map(
            (url, i) => `{"id":"l${String(i)}","type":"link","url":${JSON.stringify(url)},${base}}`
        )
        .join(',')

    const sequence = async (
        tool: Tool,
        removal: 'unpublish' | 'takedown' | 'guard' | 'none'
    ): Promise<Record<string, string>> => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await mkdir(join(vault, 'Atk'), { recursive: true })
        await writeFile(join(vault, 'Atk/links.canvas'), canvas(nodes))
        const cards = [COMPOST, COMPOST, 'Attachments/garden-plan.png'].map(
            (file, i) =>
                `{"id":"f${String(i)}","type":"file","file":"${file}","subpath":"#${HIDDEN}",${base}}`
        )
        await writeFile(join(vault, 'Atk/cards.canvas'), canvas(cards.join(',')))
        await tool(vault, copy, ['Atk/links.canvas', 'Atk/cards.canvas', COMPOST], TIME)
        const device = nodeDevice({
            noteTypes: fileNoteTypes(FIXTURE_NOTE_TYPES),
            vault,
            contentStore: copy,
            attachmentStorage: storageOf(copy)
        })
        const run = { time: LATER, device: DEVICE, face: 'command-line' } as const
        if (removal === 'unpublish') {
            await unpublish(device, [COMPOST], run)
        } else if (removal === 'takedown') {
            await takedown(device, [COMPOST], run)
        } else if (removal === 'guard') {
            await rename(join(vault, COMPOST), join(vault, '90 Locked Shed', 'Compost basics.md'))
            await publish(device, (await plan(device, { include: [], accept: [COMPOST] })).id, run)
        }
        return await storeOf(copy)
    }

    // The removals run through the command line program for the Rust side.
    const rustRemoval = async (
        removal: 'unpublish' | 'takedown' | 'guard'
    ): Promise<Record<string, string>> => {
        await using stores = await makeTestStores()
        const vault = await copyFixtureVault(stores)
        const copy = await makeContentStoreCopy(stores)
        await mkdir(join(vault, 'Atk'), { recursive: true })
        await writeFile(join(vault, 'Atk/links.canvas'), canvas(nodes))
        const cards = [COMPOST, COMPOST, 'Attachments/garden-plan.png'].map(
            (file, i) =>
                `{"id":"f${String(i)}","type":"file","file":"${file}","subpath":"#${HIDDEN}",${base}}`
        )
        await writeFile(join(vault, 'Atk/cards.canvas'), canvas(cards.join(',')))
        await viaRust(vault, copy, ['Atk/links.canvas', 'Atk/cards.canvas', COMPOST], TIME)
        const places = ['--vault', vault, '--content-store', copy]
        const tail = [
            '--attachment-storage',
            storageOf(copy),
            '--no-deploy',
            '--time',
            LATER,
            '--device',
            DEVICE
        ]
        if (removal === 'guard') {
            await rename(join(vault, COMPOST), join(vault, '90 Locked Shed', 'Compost basics.md'))
            const planned = await runRustProgram(program, [
                'plan',
                ...places,
                `--accept=${COMPOST}`
            ])
            const id = (JSON.parse(new TextDecoder().decode(planned.stdout)) as { id: string }).id
            const done = await runRustProgram(program, [
                'publish',
                ...places,
                ...tail,
                '--plan',
                id
            ])
            expect(done.exitCode, done.stderr).toBe(0)
        } else {
            const done = await runRustProgram(program, [
                removal,
                ...places,
                ...tail,
                `--path=${COMPOST}`
            ])
            expect(done.exitCode, done.stderr).toBe(0)
        }
        return await storeOf(copy)
    }

    for (const removal of ['none', 'unpublish', 'takedown', 'guard'] as const) {
        test(`both sides write the same store: ${removal}`, async () => {
            const [ts, rs] = await bothSidesAtOnce(
                () => sequence(viaTypeScript, removal),
                () => (removal === 'none' ? sequence(viaRust, 'none') : rustRemoval(removal))
            )
            expect(Object.keys(rs).sort()).toEqual(Object.keys(ts).sort())
            for (const [name, text] of Object.entries(ts)) {
                expect(rs[name], name).toBe(text)
            }
            const canvasText = Object.entries(ts)
                .filter(([name]) => name.startsWith('canvases/'))
                .map(([, text]) => text)
                .join('')
            expect(canvasText).not.toContain('Greenhouse')
            expect(canvasText).not.toContain('obsidian://')
            expect(canvasText).not.toContain('file:///')
            if (removal !== 'none') {
                expect(canvasText).not.toContain('Compost basics')
            }
        })
    }
})
