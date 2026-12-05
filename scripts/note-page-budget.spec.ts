import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The command of the HTML budget of the note pages (issue 202, R57): it reads
// the output of a build, prints one warning per page above the budget and a
// count, and never fails on a page above the budget.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SCRIPT = join(ROOT, 'scripts', 'note-page-budget.ts')

/** Text that Brotli cannot make much smaller. */
function noise(bytes: number, seed: number): string {
    let state = seed
    let text = ''
    while (text.length < bytes) {
        state = (state * 1103515245 + 12345) % 2147483648
        text += state.toString(36)
    }
    return text.slice(0, bytes)
}

let dist: string | undefined

afterEach(async () => {
    // Remove only a folder that this test made.
    if (dist !== undefined) {
        await rm(dist, { recursive: true, force: true })
        dist = undefined
    }
})

async function output(pages: Record<string, string> | undefined): Promise<string> {
    const cache = join(ROOT, '.cache')
    await mkdir(cache, { recursive: true })
    dist = await mkdtemp(join(cache, 'note-page-budget-spec-'))
    if (pages !== undefined) {
        await mkdir(join(dist, '-', 'note'), { recursive: true })
        for (const [name, html] of Object.entries(pages)) {
            await Bun.write(join(dist, '-', 'note', name), html)
        }
    }
    return dist
}

async function run(args: string[]): Promise<{ code: number; lines: string[]; errors: string }> {
    const child = Bun.spawn(['bun', SCRIPT, ...args], { stdout: 'pipe', stderr: 'pipe' })
    const [code, out, errors] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text()
    ])
    return { code, lines: out.split('\n').filter((line) => line !== ''), errors }
}

const page = (path: string, body: string): string =>
    `<html><head><link rel="canonical" href="https://notes.example${path}"></head><body>${body}</body></html>`

describe('bun run budgets:pages', () => {
    test('warns about each note page above the budget, says how many in its last line, and exits with 0', async () => {
        const folder = await output({
            'aaaaaaaaaaaaaaaa.html': page('/Big', `<p>${noise(60_000, 1)}</p>`),
            'bbbbbbbbbbbbbbbb.html': page('/Small', '<p>Small.</p>'),
            'cccccccccccccccc.html': page('/Other+big', `<p>${noise(50_000, 2)}</p>`)
        })

        const { code, lines } = await run(['--dist', folder])

        expect(code).toBe(0)
        expect(lines).toHaveLength(3)
        expect(lines[0]).toMatch(
            /^the note page https:\/\/notes\.example\/Big has \d+ bytes of HTML with Brotli, above the budget of 30000 \(R57\)$/u
        )
        expect(lines[1]).toMatch(/^the note page https:\/\/notes\.example\/Other\+big has \d+ /u)
        expect(lines[2]).toMatch(
            /^2 note pages of 3 above the HTML budget of 30000 bytes with Brotli \(R57\); 2 measured at quality 11, in [\d.]+ s$/u
        )
    }, 30_000)

    test('says 0 for a build with no note page', async () => {
        const { code, lines } = await run(['--dist', await output(undefined)])

        expect(code).toBe(0)
        expect(lines).toHaveLength(1)
        expect(lines[0]).toMatch(/^0 note pages of 0 above the HTML budget/u)
    })

    test('stops with a message when the folder is not there', async () => {
        const folder = await output(undefined)
        const { code, errors } = await run(['--dist', join(folder, 'missing')])

        expect(code).toBe(1)
        expect(errors).toContain('no output of a build at')
    })
})
