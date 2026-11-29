import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, join, resolve as resolvePath, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { canonicalPath, GRAPH_DATA_PATH, GRAPH_PATH } from '@dsebastien-website/resolver'
import { launchChrome } from '@dsebastien-website/testing'
import { wikilinksOf } from '../apps/plugin/src/publishing/links.ts'
import { brotliSize, GRAPH_BUDGET } from '../apps/site/src/budgets.ts'
import { graphDataOf, graphDataText, type GraphNote } from '../apps/site/src/graph/graph-data.ts'
import { FIRST_PICTURE_MARK } from '../apps/site/src/graph/graph-page.ts'

// The measures of the global graph at full size (issue 52, PROTO-09, R115):
// the graph data of a vault as if every note of it were published (the
// invented corpus of `bun run corpus` by default), its size raw and with
// Brotli, the time of its layout, and the time to the first picture of the
// graph page in Chrome, as a desktop and as a phone (a phone of the
// emulation, with a slower processor: not a real phone).
//
//   bun run build
//   bun scripts/graph-budget.ts [--vault <folder>] [--dist <folder>] [--runs 5]
//
// The page is the graph page of a build (`apps/site/dist` by default), served
// with the data file of the vault in place of its own. The script prints
// numbers only, never a title or a path of a note, so it can run on the
// export of the published notes of the author. It stops with an error when the
// data file is above its budget (R57).

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const { values } = parseArgs({
    options: {
        vault: { type: 'string', default: join(ROOT, '.cache', 'corpus', 'vault') },
        dist: { type: 'string', default: join(ROOT, 'apps', 'site', 'dist') },
        runs: { type: 'string', default: '5' }
    }
})

/** The note types of the corpus (its tags `type/<name>`), as canonical names with a family. */
const CORPUS_TYPES: Record<string, { name: string; one: string }> = {
    'movie': { name: 'movies', one: 'Movie' },
    'note': { name: 'permanent-notes', one: 'Permanent note' },
    'quote': { name: 'quotes', one: 'Quote' },
    'board-game': { name: 'board-games', one: 'Board game' },
    'video-game': { name: 'video-games', one: 'Video game' },
    'person': { name: 'persons', one: 'Person' },
    'tv-show': { name: 'tv-shows', one: 'TV show' },
    'article': { name: 'own-articles', one: 'Article' },
    'book': { name: 'book-notes', one: 'Book' },
    'map': { name: 'maps-of-content', one: 'Map of content' },
    'newsletter': { name: 'own-newsletters', one: 'Newsletter' },
    'song': { name: 'music-recordings', one: 'Music recording' }
}

async function markdownFiles(folder: string): Promise<string[]> {
    const names = await readdir(folder, { recursive: true })
    return names
        .filter((name) => extname(name) === '.md')
        .map((name) => name.split(sep).join('/'))
        .sort()
}

/** Writes one line of the measure. */
function print(line: string): void {
    process.stdout.write(`${line}\n`)
}

function median(values: number[]): number {
    const sorted = [...values].sort((one, two) => one - two)
    return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const vault = resolvePath(values.vault)
const files = await markdownFiles(vault)
const notes: GraphNote[] = []
const byName = new Map<string, string>()
const texts = new Map<string, string>()
for (const file of files) {
    const text = await readFile(join(vault, file), 'utf8')
    texts.set(file, text)
    const tag = /^ {2}- type\/([a-z-]+)$/mu.exec(text)?.[1]
    notes.push({
        vaultPath: file,
        path: canonicalPath(file),
        title: basename(file, '.md'),
        type: tag === undefined ? undefined : CORPUS_TYPES[tag]
    })
    const key = basename(file, '.md').toLowerCase()
    if (!byName.has(key)) byName.set(key, file)
}
const links: { from: string; to: string }[] = []
for (const [file, text] of texts) {
    for (const line of text.split('\n')) {
        for (const link of wikilinksOf(line)) {
            const name = link.linkPath.split('#')[0]?.split('/').pop()?.toLowerCase() ?? ''
            const target = byName.get(name.replace(/\.md$/u, ''))
            if (target !== undefined) links.push({ from: file, to: target })
        }
    }
}
const started = performance.now()
const data = graphDataOf(notes, links)
const layoutTime = performance.now() - started
const text = graphDataText(data)
const bytes = new TextEncoder().encode(text)
const brotli = brotliSize(bytes)
print(`notes: ${String(data.titles.length)}, edges: ${String(data.edges.length / 2)}`)
print(`data file: ${String(bytes.byteLength)} bytes raw, ${String(brotli)} bytes with Brotli`)
print(`layout and data at build time: ${layoutTime.toFixed(0)} ms`)

// The graph page of the build, served with this data file.
const dist = resolvePath(values.dist)
const page = join(dist, '-', 'graph.html')
if ((await stat(page).catch(() => undefined)) === undefined) {
    throw new Error(`${page} does not exist: run "bun run build" first`)
}
const types: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.woff2': 'font/woff2'
}
const server = Bun.serve({
    port: 0,
    async fetch(request) {
        const path = decodeURIComponent(new URL(request.url).pathname)
        if (path === GRAPH_DATA_PATH) {
            return new Response(bytes, { headers: { 'content-type': types['.json'] ?? '' } })
        }
        const file =
            path === GRAPH_PATH
                ? page
                : join(dist, ...path.split('/').filter((part) => part !== ''))
        if (
            !file.startsWith(dist) ||
            (await stat(file).catch(() => undefined))?.isFile() !== true
        ) {
            return new Response('not found', { status: 404 })
        }
        return new Response(Bun.file(file), {
            headers: { 'content-type': types[extname(file)] ?? 'application/octet-stream' }
        })
    }
})
const browser = await launchChrome()
const runs = Number(values.runs)
const measure = async (phone: boolean): Promise<number[]> => {
    const times: number[] = []
    for (let run = 0; run < runs; run += 1) {
        const context = await browser.newContext(
            phone
                ? {
                      viewport: { width: 390, height: 844 },
                      deviceScaleFactor: 3,
                      isMobile: true,
                      hasTouch: true
                  }
                : { viewport: { width: 1440, height: 900 } }
        )
        const tab = await context.newPage()
        if (phone) {
            const session = await context.newCDPSession(tab)
            await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
        }
        await tab.goto(`http://localhost:${String(server.port)}${GRAPH_PATH}`)
        await tab.waitForSelector('[data-graph-ready]', { timeout: 120_000 })
        const time = await tab.evaluate(
            (mark) => performance.getEntriesByName(mark)[0]?.startTime ?? -1,
            FIRST_PICTURE_MARK
        )
        times.push(time)
        await context.close()
    }
    return times
}
try {
    const desktop = await measure(false)
    print(
        `first picture, desktop (1440 x 900), median of ${String(runs)}: ${median(desktop).toFixed(0)} ms (${desktop.map((time) => time.toFixed(0)).join(', ')})`
    )
    const phone = await measure(true)
    print(
        `first picture, phone emulation (390 x 844, processor 4 times slower), median of ${String(runs)}: ${median(phone).toFixed(0)} ms (${phone.map((time) => time.toFixed(0)).join(', ')})`
    )
} finally {
    await browser.close()
    await server.stop(true)
}
if (brotli > GRAPH_BUDGET.dataBrotli) {
    console.error(
        `the data file is ${String(brotli)} bytes with Brotli, the budget is ${String(GRAPH_BUDGET.dataBrotli)}`
    )
    process.exit(1)
}
