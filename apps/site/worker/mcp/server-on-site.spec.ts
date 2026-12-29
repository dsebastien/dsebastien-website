import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    canonicalPath,
    DEPLOYMENT_RECORD_FILE,
    GRAPH_FACTS_PATH
} from '@dsebastien-website/resolver'
import { GONE_NOTE } from '@dsebastien-website/testing'
import type { GraphFacts } from '../../src/graph/graph-format.ts'
import { useSampleSite, type SampleSite } from '../../src/sample-site.ts'
import { createWorker } from '../worker.ts'
import { createMcpServer, MCP_PATH } from './server.ts'

// The MCP server of the site (issue 23) on the built fixture site, through the
// Worker of the site: the server and the pages say the same.

const ORIGIN = 'https://garden.example'

let site: SampleSite | undefined

beforeAll(async () => {
    site = await useSampleSite()
}, 600_000)

afterAll(async () => {
    await site?.release()
}, 120_000)

const worker = createWorker({ report: () => undefined })

/** The Worker of the site on the output of the build, with the record that a deployment writes. */
async function siteFetch(request: Request): Promise<Response> {
    const dist = site?.dist ?? ''
    return worker.fetch(request, {
        ASSETS: {
            async fetch({ url }) {
                const name = decodeURIComponent(new URL(url).pathname.slice(1))
                if (name === DEPLOYMENT_RECORD_FILE) {
                    return Response.json({
                        contentRevision: null,
                        siteRevision: 'e'.repeat(40),
                        builtAt: '2031-05-01T00:00:00Z'
                    })
                }
                const file = Bun.file(join(dist, name))
                return (await file.exists())
                    ? new Response(file)
                    : new Response(null, { status: 404 })
            }
        }
    })
}

const server = createMcpServer({
    site: { fetch: siteFetch },
    limiter: { limit: () => Promise.resolve({ success: true }) },
    cap: { take: () => Promise.resolve('open') },
    report: () => undefined
})

interface Row {
    readonly title: string
    readonly path: string
    readonly url?: string
    readonly type?: string
    readonly updated?: string
    readonly tags?: string[]
    readonly way?: string
}

interface Result {
    readonly error?: string
    readonly total?: number
    readonly rows?: Row[]
    readonly notes?: Record<string, unknown>[]
    readonly canvas?: Record<string, unknown>
}

/** Runs steps, each a command and its parameters, as an older client does. */
async function run(...steps: [command: string, params: object][]): Promise<Result[]> {
    const response = await server(
        new Request(`${ORIGIN}${MCP_PATH}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'mcp-protocol-version': '2025-11-25',
                'cf-connecting-ip': '192.0.2.7'
            },
            body: JSON.stringify({
                jsonrpc: '2.0',
                id: 1,
                method: 'tools/call',
                params: {
                    name: 'execute',
                    arguments: {
                        steps: steps.map(([command, params], index) => ({
                            id: String(index),
                            command,
                            params
                        }))
                    }
                }
            })
        })
    )
    const { result } = (await response.json()) as { result: { content: { text: string }[] } }
    return (JSON.parse(result.content[0]?.text ?? '') as { results: Result[] }).results
}

async function facts(): Promise<GraphFacts> {
    return JSON.parse(
        await readFile(join(site?.dist ?? '', GRAPH_FACTS_PATH), 'utf8')
    ) as GraphFacts
}

/** Every row of a list, page after page. */
async function everyRow(command: string, params: object = {}): Promise<Row[]> {
    const rows: Row[] = []
    for (;;) {
        const [part] = await run([command, { ...params, limit: 100, offset: rows.length }])
        rows.push(...(part?.rows ?? []))
        if (part?.total === undefined) throw new Error(part?.error ?? 'the list has no total')
        if (rows.length >= part.total) return rows
    }
}

const allNotes = (): Promise<Row[]> => everyRow('recent_notes')

describe('the MCP server on the built site', () => {
    test('finds a note by its title, reads it, and gives the license of its text', async () => {
        const [found, read] = await run(
            ['find_notes', { query: 'compost bas' }],
            ['read_note', { paths: { $from: '0', pick: 'path' } }]
        )
        const path = canonicalPath('10 Garden/Compost basics.md')
        expect(found?.rows?.[0]).toMatchObject({ title: 'Compost basics', path })
        const [note] = read?.notes ?? []
        expect(note).toMatchObject({ path, contentClass: 'own' })
        expect(note?.['license']).not.toBe('unknown')
        expect(note?.['contentSignal']).toBeDefined()
        // The same text as the site gives to every reader.
        const page = await siteFetch(
            new Request(`${ORIGIN}${path}`, { headers: { accept: 'text/markdown' } })
        )
        expect(note?.['noteText']).toBe(await page.text())
    })

    test('gives each note the license that its header block states', async () => {
        const notes = await allNotes()
        const classes = new Set<unknown>()
        for (const { path } of notes) {
            const [read] = await run(['read_note', { paths: [path] }])
            const [note] = read?.notes ?? []
            expect(note?.['noteText'], path).toBeDefined()
            classes.add(note?.['contentClass'])
        }
        expect(classes.has('unknown')).toBe(false)
        expect(classes.has('own')).toBe(true)
    })

    // One data for both: a page and the server never disagree on a link.
    test('gives the backlinks that the page of each note shows', async () => {
        const htmlOf = async (path: string): Promise<string> =>
            (
                await siteFetch(
                    new Request(new URL(path, ORIGIN), { headers: { accept: 'text/html' } })
                )
            ).text()
        let compared = 0
        for (const { path } of await allNotes()) {
            const page = await htmlOf(path)
            // A note with many backlinks has a page that shows all of them.
            const all = /href="(\/-\/backlinks\/[^"]+)"/u.exec(page)?.[1]
            const html = all === undefined ? page : await htmlOf(all)
            const shown = [...html.matchAll(/data-backlink>\s*<a[^>]*?href="([^"]+)"/gu)].map(
                ([, href = '']) => href.replaceAll('&#38;', '&').replaceAll('&amp;', '&')
            )
            const linked = await everyRow('linked_notes', { path, way: 'in' })
            expect(linked.map((row) => row.path).sort(), path).toEqual(shown.sort())
            compared += shown.length
        }
        expect(compared).toBeGreaterThan(500)
    }, 60_000)

    test('gives the notes that the page of a tag lists, and the types that a search names', async () => {
        const { tags } = await facts()
        expect(tags.length).toBeGreaterThan(3)
        for (const tag of tags) {
            const listed = await everyRow('list_notes', { tag })
            const page = await siteFetch(
                new Request(new URL(`/-/tags/${tag}`, ORIGIN), { headers: { accept: 'text/html' } })
            )
            expect(page.status, tag).toBe(200)
            const html = await page.text()
            for (const { path } of listed.slice(0, 20)) {
                expect(html, tag).toContain(`href="${path.replaceAll('&', '&#38;')}"`)
            }
        }
        for (const { title, type } of await allNotes()) {
            if (type === undefined) continue
            const [found] = await run(['find_notes', { query: title }])
            expect(
                found?.rows?.some((row) => row.title === title && row.type === type),
                title
            ).toBe(true)
        }
    }, 60_000)

    test('gives the day that the index for agents gives each note', async () => {
        const days = new Map<string, string | undefined>()
        const folder = join(site?.dist ?? '', '-', 'llms')
        for (const name of await readdir(folder, { recursive: true })) {
            if (!name.endsWith('.txt')) continue
            for (const line of (await readFile(join(folder, name), 'utf8')).split('\n')) {
                const path = /\/-\/md(\/.*?)\.md\)/u.exec(line)?.[1]
                if (path === undefined) continue
                days.set(path, [...line.matchAll(/\d{4}-\d{2}-\d{2}/gu)].at(-1)?.[0])
            }
        }
        let compared = 0
        for (const { path, updated } of await allNotes()) {
            if (!days.has(path)) continue
            expect(updated, path).toBe(days.get(path))
            if (updated !== undefined) compared += 1
        }
        expect(compared).toBeGreaterThan(100)
    })

    test('lists the canvases that the index for agents lists, with their days', async () => {
        const index = await readFile(join(site?.dist ?? '', 'llms.txt'), 'utf8')
        const lines = [...index.matchAll(/\/-\/md(\/\S+\.canvas)\.md\).*\(updated ([\d-]+)\)$/gmu)]
        const listed = await everyRow('list_canvases')
        expect(listed.length).toBeGreaterThan(1)
        expect(listed.map(({ path, updated }) => [path, updated]).sort()).toEqual(
            lines.map(([, path, day]) => [path, day]).sort()
        )
        for (const { title, path, url } of listed) {
            const [found] = await run(['find_notes', { query: title }])
            expect(found?.rows?.some((row) => row.path === path && row.type === 'Canvas')).toBe(
                true
            )
            const page = await siteFetch(
                new Request(new URL(new URL(url ?? '').pathname, ORIGIN), {
                    headers: { accept: 'text/html' }
                })
            )
            expect(page.status, path).toBe(200)
        }
    })

    test('gives each canvas as the public files of the site give it, in both formats', async () => {
        const textOf = async (path: string): Promise<string> =>
            (await siteFetch(new Request(`${ORIGIN}${path}`))).text()
        const jsonOf = JSON.parse as (text: string) => unknown
        let withheld = 0
        for (const { path } of await everyRow('list_canvases')) {
            const [markdown, json, wrong] = await run(
                ['read_canvas', { path }],
                ['read_canvas', { path, format: 'json' }],
                ['read_note', { paths: [path] }]
            )
            const text = await textOf(`/-/md${path}.md`)
            const cut = markdown?.canvas?.['notice'] !== undefined
            const given = String(markdown?.canvas?.['canvasText'])
            expect(cut ? text.startsWith(given) : text === given, path).toBe(true)
            expect(markdown?.canvas, path).toMatchObject({ path, contentClass: 'own' })
            expect(markdown?.canvas?.['license'], path).not.toBe('unknown')
            expect(markdown?.canvas?.['contentSignal'], path).toBeDefined()
            expect(json?.canvas?.['canvasJson'], path).toEqual(
                jsonOf(await textOf(`/-/canvas-file${path}`))
            )
            expect(wrong?.notes?.[0]?.['problem'], path).toContain('read_canvas')
            if (/^Not published$/mu.test(text)) withheld += 1
        }
        // A canvas with a withheld card is among them: its public file is the only source.
        expect(withheld).toBeGreaterThan(0)
    })

    test('holds nothing of a note that is unpublished or was never published', async () => {
        const path = canonicalPath(GONE_NOTE)
        const [read] = await run(['read_note', { paths: [path] }])
        expect(read?.notes).toEqual([{ path, problem: 'The author unpublished this note.' }])
        const [linked] = await run(['linked_notes', { path }])
        expect(linked?.error).toContain('No published note')
        const paths = (await allNotes()).map((row) => row.path)
        expect(paths).not.toContain(path)
        expect(paths.some((one) => one.includes('Locked+Shed'))).toBe(false)
        const [guarded] = await run([
            'read_note',
            { paths: [canonicalPath('90 Locked Shed/Greenhouse alarm code.md')] }
        ])
        expect(guarded?.notes?.[0]?.['noteText']).toBeUndefined()
    })

    test('has facts of a build that no deployment started', async () => {
        const { release, version } = await facts()
        expect([release, version]).toEqual([null, 2])
    })
})
