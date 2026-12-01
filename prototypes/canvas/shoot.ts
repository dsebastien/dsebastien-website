// Takes the screenshots of the prototype of issue 82 with Chrome through the
// DevTools protocol, in real time (headless Chrome gets the size of a phone
// wrong from the command line). Needs the server of `serve.ts` running.
//
//     bun prototypes/canvas/shoot.ts [output folder] [name filter] [--extra]
//
// The default output folder is `.content/shots-82/` (ignored by git).

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = process.env['CHROME'] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const DEBUG_PORT = 9282
const SITE = 'http://localhost:4182'
// With `--extra`: the canvases of the second vault (`extra.ts`), each on a
// desktop and on a phone, into `.content/shots-82-real/`, with a list of
// their titles (`index.txt`). The names of the files are numbers.
const options = process.argv.slice(2).filter((each) => !each.startsWith('--'))
const extra = process.argv.includes('--extra')
const output =
    options[0] ??
    join(import.meta.dirname, extra ? '../../.content/shots-82-real' : '../../.content/shots-82')
const filter = options[1] ?? ''

interface Shot {
    readonly name: string
    readonly path: string
    readonly phone?: boolean
    /** The whole page, not only the screen. */
    readonly full?: boolean
    /** A script of the page to run before the picture. */
    readonly act?: string
}

const CANVAS = '/10+Garden/Garden+plan.canvas'
const SMALL = '/10+Garden/Seed+swap.canvas'
const NOTE = '/10+Garden/Garden+journal'
const click = (action: string, times = 1): string =>
    `(async () => { for (let i = 0; i < ${String(times)}; i += 1) { document.querySelector('[data-canvas-action="${action}"]').click(); await new Promise((r) => setTimeout(r, 400)) } })()`

const SHOTS: readonly Shot[] = [
    { name: 'page-desktop-aurora-dark', path: `${CANVAS}?design=aurora&mode=dark` },
    { name: 'page-desktop-aurora-light', path: `${CANVAS}?design=aurora&mode=light` },
    { name: 'page-desktop-signal-dark', path: `${CANVAS}?design=signal&mode=dark` },
    { name: 'page-desktop-signal-light', path: `${CANVAS}?design=signal&mode=light` },
    { name: 'page-desktop-no-script', path: `${CANVAS}?mode=dark&script=off` },
    { name: 'page-desktop-list', path: `${CANVAS}?mode=dark&view=list`, full: true },
    { name: 'page-desktop-zoomed', path: `${CANVAS}?mode=dark`, act: click('in', 3) },
    { name: 'page-desktop-small-canvas', path: `${SMALL}?mode=light` },
    { name: 'page-phone-table', path: `${SMALL}?mode=dark`, phone: true, full: true },
    { name: 'page-phone-dark', path: `${CANVAS}?mode=dark`, phone: true, full: true },
    { name: 'page-phone-light', path: `${CANVAS}?mode=light`, phone: true, full: true },
    { name: 'page-phone-signal-dark', path: `${CANVAS}?design=signal&mode=dark`, phone: true },
    { name: 'page-phone-board', path: `${CANVAS}?mode=dark&view=board`, phone: true },
    {
        name: 'page-phone-board-zoomed',
        path: `${CANVAS}?mode=dark&view=board`,
        phone: true,
        act: click('in', 4)
    },
    { name: 'note-desktop-dark', path: `${NOTE}?mode=dark`, full: true },
    { name: 'note-desktop-light', path: `${NOTE}?mode=light`, full: true },
    { name: 'note-phone-dark', path: `${NOTE}?mode=dark`, phone: true, full: true }
]

/** The shots of the canvases of the second vault, from the list of pages of the server. */
async function extraShots(): Promise<Shot[]> {
    const pages = (await (await fetch(`${SITE}/-/pages.json`)).json()) as {
        href: string
        title: string
        extra: boolean
    }[]
    const canvases = pages.filter((page) => page.extra)
    await Bun.write(
        join(output, 'index.txt'),
        canvases
            .map(
                (page, index) => `${String(index + 1).padStart(2, '0')} ${page.title}
`
            )
            .join('')
    )
    return canvases.flatMap((page, index) => {
        const number = String(index + 1).padStart(2, '0')
        return [
            { name: `real-${number}-desktop`, path: `${page.href}?mode=dark` },
            { name: `real-${number}-phone`, path: `${page.href}?mode=dark`, phone: true }
        ]
    })
}

mkdirSync(output, { recursive: true })
const shots = extra ? await extraShots() : SHOTS
const chrome = Bun.spawn(
    [
        CHROME,
        '--headless=new',
        `--remote-debugging-port=${String(DEBUG_PORT)}`,
        `--user-data-dir=${join(output, '..', 'chrome-profile-82')}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--hide-scrollbars',
        'about:blank'
    ],
    { stdout: 'ignore', stderr: 'ignore' }
)

const wait = (milliseconds: number): Promise<void> =>
    new Promise((done) => {
        setTimeout(done, milliseconds)
    })

try {
    let target: string | undefined
    for (let attempt = 0; attempt < 50 && target === undefined; attempt += 1) {
        try {
            const answer = await fetch(`http://127.0.0.1:${String(DEBUG_PORT)}/json`)
            const list = (await answer.json()) as { type: string; webSocketDebuggerUrl: string }[]
            target = list.find((each) => each.type === 'page')?.webSocketDebuggerUrl
        } catch {
            await wait(200)
        }
    }
    if (target === undefined) throw new Error('Chrome did not start')
    const socket = new WebSocket(target)
    await new Promise((opened) => {
        socket.addEventListener('open', opened, { once: true })
    })
    let sent = 0
    const pending = new Map<number, (value: unknown) => void>()
    const problems: string[] = []
    socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as {
            id?: number
            method?: string
            params?: {
                entry?: { level?: string; text?: string }
                exceptionDetails?: { text?: string }
            }
            result?: unknown
            error?: unknown
        }
        if (message.id !== undefined) {
            pending.get(message.id)?.(message.error === undefined ? message.result : message)
            pending.delete(message.id)
        } else if (
            message.method === 'Log.entryAdded' &&
            message.params?.entry?.level === 'error'
        ) {
            problems.push(message.params.entry.text ?? 'an error')
        } else if (message.method === 'Runtime.exceptionThrown') {
            problems.push(message.params?.exceptionDetails?.text ?? 'an exception')
        }
    })
    const send = <T>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
        sent += 1
        const id = sent
        return new Promise<T>((answered) => {
            pending.set(id, (value) => {
                answered(value as T)
            })
            socket.send(JSON.stringify({ id, method, params }))
        })
    }
    const evaluate = async (expression: string): Promise<unknown> =>
        (
            await send<{ result?: { value?: unknown } }>('Runtime.evaluate', {
                expression,
                returnByValue: true,
                awaitPromise: true
            })
        ).result?.value
    await send('Page.enable')
    await send('Log.enable')
    await send('Runtime.enable')
    for (const shot of shots.filter((each) => each.name.includes(filter))) {
        const phone = shot.phone === true
        const size = phone ? { width: 390, height: 844 } : { width: 1600, height: 1000 }
        await send('Emulation.setDeviceMetricsOverride', {
            ...size,
            deviceScaleFactor: phone ? 2 : 1,
            mobile: phone
        })
        await send('Emulation.setTouchEmulationEnabled', {
            enabled: phone,
            maxTouchPoints: phone ? 5 : 0
        })
        await send('Emulation.setEmulatedMedia', {
            features: [
                { name: 'hover', value: phone ? 'none' : 'hover' },
                { name: 'pointer', value: phone ? 'coarse' : 'fine' },
                { name: 'any-pointer', value: phone ? 'coarse' : 'fine' }
            ]
        })
        problems.length = 0
        await send('Page.navigate', { url: `${SITE}${shot.path}` })
        let ready = false
        for (let attempt = 0; attempt < 100 && !ready; attempt += 1) {
            await wait(100)
            ready =
                (await evaluate(
                    "document.readyState === 'complete' && document.fonts.status === 'loaded'"
                )) === true
        }
        await wait(300)
        if (shot.act !== undefined) {
            await evaluate(shot.act)
            await wait(500)
        }
        // A page must never scroll sideways (the mobile rules of the site).
        const sideways = await evaluate(
            'document.documentElement.scrollWidth > document.documentElement.clientWidth'
        )
        const picture = await send<{ data: string }>('Page.captureScreenshot', {
            format: 'png',
            captureBeyondViewport: shot.full === true
        })
        await Bun.write(join(output, `${shot.name}.png`), Buffer.from(picture.data, 'base64'))
        process.stdout.write(
            `${shot.name}${ready ? '' : ' (not ready)'}${sideways === true ? ' (THE PAGE SCROLLS SIDEWAYS)' : ''}${
                problems.length === 0 ? '' : ` (${problems.join('; ')})`
            }\n`
        )
    }
    socket.close()
} finally {
    chrome.kill()
}
