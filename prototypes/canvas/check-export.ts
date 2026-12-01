// Checks the pictures of a canvas (prototype of issue 82, decision D29) with
// real clicks: Chrome through the DevTools protocol, in real time. It opens
// the menu, copies and downloads the PNG and the SVG, reads the clipboard
// back, and looks at the files: the SVG is plain SVG with nothing of another
// address, the PNG has the expected size and is not blank. Needs the server
// of `serve.ts`.
//
//     bun prototypes/canvas/check-export.ts [--extra]
//
// The files go to `.content/exports-82/` (ignored by git: with `--extra` they
// hold the canvases of the second vault), with a picture of each SVG file
// alone in a page with no style sheet.

import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Transformer } from '@napi-rs/image'
import { pngLimits, pngSize } from './client/export-rules.ts'
import { NOT_PUBLISHED } from './render.ts'
import { PRIVATE_PATH, PRIVATE_TEXT } from './vault.ts'

const CHROME = process.env['CHROME'] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const DEBUG_PORT = 9285
const SITE = 'http://localhost:4182'
const OUTPUT = join(import.meta.dirname, '../../.content/exports-82')
const DOWNLOADS = join(OUTPUT, 'downloads')
const extra = process.argv.includes('--extra')

interface Page {
    readonly href: string
    readonly title: string
    readonly kind: string
    readonly extra: boolean
    readonly width: number
}

const wait = (milliseconds: number): Promise<void> =>
    new Promise((done) => {
        setTimeout(done, milliseconds)
    })

rmSync(DOWNLOADS, { recursive: true, force: true })
mkdirSync(DOWNLOADS, { recursive: true })
const chrome = Bun.spawn(
    [
        CHROME,
        '--headless=new',
        `--remote-debugging-port=${String(DEBUG_PORT)}`,
        `--user-data-dir=${join(OUTPUT, '..', 'chrome-profile-82-export')}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--hide-scrollbars',
        '--allow-file-access-from-files',
        'about:blank'
    ],
    { stdout: 'ignore', stderr: 'ignore' }
)

let failures = 0
function report(name: string, ok: boolean, detail = ''): void {
    if (!ok) failures += 1
    process.stdout.write(
        `${ok ? 'pass' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}\n`
    )
}

try {
    let target: string | undefined
    let browser: string | undefined
    for (let attempt = 0; attempt < 50 && target === undefined; attempt += 1) {
        try {
            const list = (await (
                await fetch(`http://127.0.0.1:${String(DEBUG_PORT)}/json`)
            ).json()) as { type: string; webSocketDebuggerUrl: string }[]
            target = list.find((each) => each.type === 'page')?.webSocketDebuggerUrl
            const version = (await (
                await fetch(`http://127.0.0.1:${String(DEBUG_PORT)}/json/version`)
            ).json()) as { webSocketDebuggerUrl: string }
            browser = version.webSocketDebuggerUrl
        } catch {
            await wait(200)
        }
    }
    if (target === undefined || browser === undefined) throw new Error('Chrome did not start')
    const connect = async (
        address: string
    ): Promise<<T>(method: string, params?: Record<string, unknown>) => Promise<T>> => {
        const socket = new WebSocket(address)
        await new Promise((opened) => {
            socket.addEventListener('open', opened, { once: true })
        })
        let sent = 0
        const pending = new Map<number, (value: unknown) => void>()
        socket.addEventListener('message', (event) => {
            const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown }
            if (message.id !== undefined) {
                pending.get(message.id)?.(message.result)
                pending.delete(message.id)
            }
        })
        return <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
            sent += 1
            const id = sent
            return new Promise<T>((answered) => {
                pending.set(id, (value) => {
                    answered(value as T)
                })
                socket.send(JSON.stringify({ id, method, params }))
            })
        }
    }
    const send = await connect(target)
    const all = await connect(browser)
    await all('Browser.grantPermissions', {
        origin: SITE,
        permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite']
    })
    await all('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS })
    const evaluate = async <T>(expression: string): Promise<T> =>
        (
            await send<{ result: { value: T } }>('Runtime.evaluate', {
                expression,
                returnByValue: true,
                awaitPromise: true
            })
        ).result.value
    await send('Page.enable')
    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await send('Emulation.setDeviceMetricsOverride', {
        width: 1600,
        height: 1000,
        deviceScaleFactor: 1,
        mobile: false
    })
    const open = async (address: string): Promise<void> => {
        await send('Page.navigate', { url: address })
        for (let attempt = 0; attempt < 100; attempt += 1) {
            await wait(100)
            if (await evaluate<boolean>("document.readyState === 'complete'")) break
        }
        await wait(400)
    }
    /** A real click in the middle of an element. */
    const click = async (selector: string): Promise<void> => {
        const place = await evaluate<{ x: number; y: number }>(`(() => {
            const r = document.querySelector('${selector}').getBoundingClientRect()
            return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
        })()`)
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
            await send('Input.dispatchMouseEvent', {
                type,
                ...place,
                button: type === 'mouseMoved' ? 'none' : 'left',
                buttons: type === 'mousePressed' ? 1 : 0,
                clickCount: type === 'mouseMoved' ? 0 : 1
            })
        }
        await wait(150)
    }
    /** Opens the menu, presses one choice, and waits for the message. */
    const choose = async (action: string): Promise<string> => {
        await evaluate(`document.querySelector('[data-canvas-message]').textContent = ''`)
        await click('[data-canvas-export-menu] > summary')
        await click(`[data-canvas-export="${action}"]`)
        for (let attempt = 0; attempt < 600; attempt += 1) {
            const text = await evaluate<string>(
                `document.querySelector('[data-canvas-message]').textContent`
            )
            if (text !== '' && !text.startsWith('Making')) return text
            await wait(200)
        }
        return 'no message'
    }
    /** What the clipboard holds: its types, and one of them as text or as base 64. */
    const clipboard = (type: string): Promise<{ types: string[]; data: string }> =>
        evaluate(`(async () => {
            const [item] = await navigator.clipboard.read()
            const types = item === undefined ? [] : [...item.types]
            if (!types.includes('${type}')) return { types, data: '' }
            const blob = await item.getType('${type}')
            if ('${type}' !== 'image/png') return { types, data: await blob.text() }
            const bytes = new Uint8Array(await blob.arrayBuffer())
            let text = ''
            for (let index = 0; index < bytes.length; index += 32768) {
                text += String.fromCharCode(...bytes.subarray(index, index + 32768))
            }
            return { types, data: btoa(text) }
        })()`)
    /** The name of a finished download: a file whose size is the same two times. */
    const downloaded = async (ending: string): Promise<string | undefined> => {
        let last = -1
        for (let attempt = 0; attempt < 600; attempt += 1) {
            const name = readdirSync(DOWNLOADS).find((each) => each.endsWith(ending))
            if (name !== undefined) {
                const size = Bun.file(join(DOWNLOADS, name)).size
                if (size > 0 && size === last) return name
                last = size
            }
            await wait(250)
        }
        return undefined
    }
    /** The size of a PNG, and whether it shows more than one color. */
    const look = async (
        bytes: Uint8Array
    ): Promise<{ width: number; height: number; colors: number }> => {
        const { width, height } = await new Transformer(Buffer.from(bytes)).metadata()
        const small = await new Transformer(Buffer.from(bytes)).resize(96, 96).rawPixels()
        const colors = new Set<number>()
        for (let index = 0; index + 2 < small.length; index += 4) {
            colors.add(
                ((small[index] ?? 0) << 16) |
                    ((small[index + 1] ?? 0) << 8) |
                    (small[index + 2] ?? 0)
            )
        }
        return { width, height, colors: colors.size }
    }
    /** What must hold for the text of an exported SVG. Returns the number of its lines of text. */
    const checkSvg = async (label: string, svg: string, invented: boolean): Promise<void> => {
        report(
            `${label}: is plain SVG, with no HTML card`,
            !svg.includes('foreignObject') && !/\sclass=/u.test(svg) && !/\sstyle=/u.test(svg)
        )
        const outside = [...svg.matchAll(/<image[^>]*?xlink:href="([^"]{0,12})/gu)].filter(
            ([, start]) => !start?.startsWith('data:')
        )
        report(
            `${label}: holds its images as data, and loads nothing`,
            outside.length === 0 && !svg.includes('url(http')
        )
        const lines = svg.split('<text').length - 1
        const wellFormed = await evaluate<boolean>(
            `new DOMParser().parseFromString(${JSON.stringify(svg)}, 'image/svg+xml').querySelector('parsererror') === null`
        )
        report(
            `${label}: is well formed, with real text`,
            wellFormed && lines > 3,
            `${String(lines)} lines of text, ${String(Math.round(svg.length / 1024))} KB`
        )
        if (invented) {
            const secrets = [PRIVATE_PATH, '30 Private', 'Neighbour', 'Fence costs', PRIVATE_TEXT]
            report(
                `${label}: the card of the note that is not published is the plain box`,
                svg.includes(NOT_PUBLISHED) && secrets.every((secret) => !svg.includes(secret))
            )
        }
    }

    const checkCanvas = async (
        name: string,
        page: Page,
        mode: string,
        invented: boolean
    ): Promise<void> => {
        const label = `${name}, ${mode}`
        const file = (part: string): string => join(OUTPUT, `${name}-${mode}-${part}`)
        await open(`${SITE}${page.href}?mode=${mode}`)
        const frame = await evaluate<string>(
            `document.querySelector('[data-canvas-picture]').dataset.canvasFrame`
        )
        const [, , width = 0, height = 0] = frame.split(' ').map(Number)
        const expected = pngSize({ width, height }, pngLimits(false))
        // The reader is close to one corner of the board: the picture is the whole canvas all the same.
        const corner = await evaluate<{ x: number; y: number }>(`(() => {
            const r = document.querySelector('[data-canvas-view]').getBoundingClientRect()
            return { x: r.x + r.width * 0.2, y: r.y + Math.min(r.height, 600) * 0.3 }
        })()`)
        for (let turn = 0; turn < 6; turn += 1) {
            await send('Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                ...corner,
                deltaX: 0,
                deltaY: -100
            })
            await wait(80)
        }
        const zoomed = await evaluate<string>(
            `document.querySelector('[data-canvas-picture]').getAttribute('viewBox')`
        )

        const copiedPng = await choose('copy-png')
        const png = await clipboard('image/png')
        const pngBytes = Uint8Array.from(atob(png.data), (character) => character.charCodeAt(0))
        await Bun.write(file('copied.png'), pngBytes)
        const seen = png.data === '' ? { width: 0, height: 0, colors: 0 } : await look(pngBytes)
        report(
            `${label}: copies a PNG`,
            copiedPng.startsWith('Copied as PNG') && png.types.includes('image/png'),
            copiedPng
        )
        report(
            `${label}: the PNG is the whole canvas at the expected size, and not blank`,
            seen.width === expected.width && seen.height === expected.height && seen.colors > 8,
            `${String(seen.width)} × ${String(seen.height)} px, scale ${String(Math.round(expected.scale * 100) / 100)}, ${String(Math.round(pngBytes.length / 1024))} KB`
        )

        const copiedSvg = await choose('copy-svg')
        const picture = await clipboard('image/svg+xml')
        const source = await clipboard('text/plain')
        const svg = picture.data === '' ? source.data : picture.data
        await Bun.write(file('copied.svg'), svg)
        report(
            `${label}: copies an SVG`,
            copiedSvg.startsWith('Copied') && svg.startsWith('<svg'),
            `${copiedSvg} [${picture.types.join(', ')}]`
        )
        report(
            `${label}: the board is zoomed in, and the picture is the whole canvas`,
            zoomed !== frame && svg.includes(`viewBox="${frame}"`),
            `the board shows ${zoomed}`
        )
        await checkSvg(`${label}, copied SVG`, svg, invented)

        const savedSvg = await choose('download-svg')
        const svgName = await downloaded('.svg')
        if (svgName !== undefined) renameSync(join(DOWNLOADS, svgName), file('downloaded.svg'))
        report(
            `${label}: downloads an SVG`,
            savedSvg === 'Downloaded as SVG.' && svgName !== undefined,
            svgName === undefined ? savedSvg : 'the file has the title of the canvas'
        )
        const savedPng = await choose('download-png')
        const pngName = await downloaded('.png')
        if (pngName !== undefined) renameSync(join(DOWNLOADS, pngName), file('downloaded.png'))
        const saved =
            pngName === undefined
                ? { width: 0, height: 0, colors: 0 }
                : await look(await Bun.file(file('downloaded.png')).bytes())
        report(
            `${label}: downloads a PNG of the same size`,
            savedPng.startsWith('Downloaded as PNG') &&
                saved.width === expected.width &&
                saved.height === expected.height &&
                saved.colors > 8,
            savedPng
        )

        // The SVG file alone, in a page with no style sheet: what another program has to draw.
        if (svgName !== undefined) {
            const alone = file('svg-alone.html')
            await Bun.write(
                alone,
                `<!doctype html><title>The SVG alone</title><img src="${name}-${mode}-downloaded.svg" width="1600">`
            )
            await open(pathToFileURL(alone).href)
            let drawn = false
            for (let attempt = 0; attempt < 120 && !drawn; attempt += 1) {
                await wait(250)
                drawn = await evaluate<boolean>(`document.querySelector('img').naturalWidth > 0`)
            }
            report(`${label}: the SVG file opens alone, as an image`, drawn)
            const shot = await send<{ data: string }>('Page.captureScreenshot', {
                format: 'png',
                captureBeyondViewport: true
            })
            await Bun.write(file('svg-alone.png'), Buffer.from(shot.data, 'base64'))
        }
    }

    const pages = (await (await fetch(`${SITE}/-/pages.json`)).json()) as Page[]
    const canvases = pages.filter((page) => page.kind === 'canvas')
    const [sample] = canvases.filter((page) => !page.extra)
    if (sample === undefined) throw new Error('the server has no canvas')
    for (const mode of ['dark', 'light']) await checkCanvas('invented', sample, mode, true)
    if (extra) {
        const real = canvases.filter((page) => page.extra).sort((one, two) => one.width - two.width)
        const largest = real.at(-1)
        const medium = real[Math.floor(real.length / 2)]
        if (largest === undefined || medium === undefined) throw new Error('no second vault')
        for (const mode of ['dark', 'light']) {
            await checkCanvas('medium', medium, mode, false)
            await checkCanvas('largest', largest, mode, false)
        }
    }
} finally {
    chrome.kill()
}
process.stdout.write(failures === 0 ? 'every check passes\n' : `${String(failures)} checks FAIL\n`)
process.exit(failures === 0 ? 0 : 1)
