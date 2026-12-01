// Checks the zoom and the pan of the boards with real events (prototype of
// issue 82, decision D28): Chrome through the DevTools protocol, in real time,
// with the wheel, the buttons and the touches of `Input.dispatch…Event`, as a
// hand sends them. It reads the `viewBox` of the picture and the scroll of
// the page before and after each gesture. Needs the server of `serve.ts`.
//
//     bun prototypes/canvas/check-gestures.ts [--extra] [--only=<a part of the name of a group>]
//
// With `--extra`: also the largest and the smallest canvas of the second
// vault (`extra.ts`), with two pictures into `.content/shots-82-real/`.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const CHROME = process.env['CHROME'] ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const DEBUG_PORT = 9283
const SITE = 'http://localhost:4182'
const SHOTS = join(import.meta.dirname, '../../.content/shots-82-real')
const extra = process.argv.includes('--extra')
/** A part of the name of the groups of checks to run. */
const only = process.argv.find((each) => each.startsWith('--only='))?.slice('--only='.length) ?? ''

interface Page {
    readonly href: string
    readonly title: string
    readonly kind: string
    readonly extra: boolean
    readonly width: number
}

/** What a check reads of the page. */
interface State {
    /** The `viewBox` of the picture: x, y, width, height. */
    readonly view: readonly [number, number, number, number]
    /** The box of the board on the screen. */
    readonly box: { x: number; y: number; width: number; height: number }
    readonly scroll: number
    readonly live: boolean
    readonly focused: boolean
}

const wait = (milliseconds: number): Promise<void> =>
    new Promise((done) => {
        setTimeout(done, milliseconds)
    })

/** The browser of this run. Without one, this run starts one run for each browser. */
const session = process.argv
    .find((each) => each.startsWith('--session='))
    ?.slice('--session='.length)
if (session === undefined) {
    // Each check of a phone has a browser of its own: headless Chrome gives no
    // touch to a second page after a pinch on the first one.
    const sessions = ['desktop', 'phone-1', 'phone-2', ...(extra ? ['phone-3', 'phone-4'] : [])]
    let failed = 0
    for (const each of sessions) {
        const run = Bun.spawnSync(
            ['bun', import.meta.filename, ...process.argv.slice(2), `--session=${each}`],
            { stdout: 'inherit', stderr: 'inherit' }
        )
        if (run.exitCode !== 0) failed += 1
    }
    process.stdout.write(
        failed === 0 ? 'every check passes\n' : `${String(failed)} runs have a check that FAILS\n`
    )
    process.exit(failed === 0 ? 0 : 1)
}

mkdirSync(SHOTS, { recursive: true })
const chrome = Bun.spawn(
    [
        CHROME,
        '--headless=new',
        `--remote-debugging-port=${String(DEBUG_PORT)}`,
        `--user-data-dir=${join(SHOTS, '..', `chrome-profile-82-${session}`)}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--hide-scrollbars',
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
    socket.addEventListener('message', (event) => {
        const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown }
        if (message.id !== undefined) {
            pending.get(message.id)?.(message.result)
            pending.delete(message.id)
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
    const evaluate = async <T>(expression: string): Promise<T> =>
        (
            await send<{ result: { value: T } }>('Runtime.evaluate', {
                expression,
                returnByValue: true,
                awaitPromise: true
            })
        ).result.value
    await send('Page.enable')

    const screen = async (phone: boolean): Promise<void> => {
        await send('Emulation.setDeviceMetricsOverride', {
            width: phone ? 390 : 1600,
            height: phone ? 844 : 1000,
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
    }
    const open = async (path: string): Promise<void> => {
        await send('Page.navigate', { url: `${SITE}${path}` })
        for (let attempt = 0; attempt < 100; attempt += 1) {
            await wait(100)
            const ready = await evaluate<boolean>(
                "document.readyState === 'complete' && document.fonts.status === 'loaded'"
            )
            if (ready) break
        }
        await wait(300)
        // A click on a link is recorded and goes nowhere: the check stays on its page.
        await evaluate(`(() => {
            window.clicks = []
            document.addEventListener('click', (event) => {
                const link = event.target instanceof Element ? event.target.closest('a') : null
                window.clicks.push({ link: link === null ? null : link.getAttribute('href'), prevented: event.defaultPrevented })
                event.preventDefault()
            })
        })()`)
    }
    const state = (): Promise<State> =>
        evaluate<State>(`(() => {
            const box = document.querySelector('[data-canvas-view]')
            const picture = document.querySelector('[data-canvas-picture]')
            const rectangle = box.getBoundingClientRect()
            const view = picture.viewBox.baseVal
            return {
                view: [view.x, view.y, view.width, view.height],
                box: { x: rectangle.x, y: rectangle.y, width: rectangle.width, height: rectangle.height },
                scroll: window.scrollY,
                live: document.querySelector('[data-canvas-board]').classList.contains('canvas-live'),
                focused: document.activeElement === box
            }
        })()`)
    /** Waits until the board is live, for 4 seconds at most. Returns the time, in milliseconds. */
    const untilLive = async (): Promise<number> => {
        const started = performance.now()
        while (performance.now() - started < 4000 && !(await state()).live) await wait(50)
        return Math.round(performance.now() - started)
    }
    /** The middle of an element of the board that shows inside its box, or null. */
    const placeOf = (selector: string): Promise<{ x: number; y: number } | null> =>
        evaluate(`(() => {
            const box = document.querySelector('[data-canvas-view]').getBoundingClientRect()
            for (const element of document.querySelectorAll('[data-canvas-view] ${selector}')) {
                const r = element.getBoundingClientRect()
                const x = r.x + r.width / 2
                const y = r.y + r.height / 2
                if (r.width > 0 && x > box.x + 20 && x < box.right - 20 && y > Math.max(box.y, 0) + 20 && y < Math.min(box.bottom, innerHeight) - 20) {
                    return { x, y }
                }
            }
            return null
        })()`)
    const mouse = (type: string, x: number, y: number, more: Record<string, unknown> = {}) =>
        send('Input.dispatchMouseEvent', { type, x, y, ...more })
    const wheel = async (x: number, y: number, deltaY: number, modifiers = 0): Promise<void> => {
        await mouse('mouseWheel', x, y, { deltaX: 0, deltaY, modifiers })
        await wait(80)
    }
    const drag = async (x: number, y: number, dx: number, dy: number): Promise<void> => {
        await mouse('mouseMoved', x, y)
        await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 })
        for (let step = 1; step <= 8; step += 1) {
            await mouse('mouseMoved', x + (dx * step) / 8, y + (dy * step) / 8, {
                button: 'left',
                buttons: 1
            })
            await wait(20)
        }
        await mouse('mouseReleased', x + dx, y + dy, { button: 'left', clickCount: 1 })
        await wait(150)
    }
    const click = async (x: number, y: number): Promise<void> => {
        await mouse('mouseMoved', x, y)
        await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 })
        await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 })
        await wait(150)
    }
    const key = async (name: string, code: number): Promise<void> => {
        const text = name.length === 1 ? { text: name } : {}
        await send('Input.dispatchKeyEvent', {
            type: 'keyDown',
            key: name,
            windowsVirtualKeyCode: code,
            ...text
        })
        await send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key: name,
            windowsVirtualKeyCode: code
        })
        await wait(120)
    }
    const touch = async (type: string, points: { x: number; y: number }[]): Promise<void> => {
        await send('Input.dispatchTouchEvent', {
            type,
            touchPoints: points.map((point, id) => ({ ...point, id }))
        })
        await wait(30)
    }
    const shot = async (name: string): Promise<void> => {
        const picture = await send<{ data: string }>('Page.captureScreenshot', { format: 'png' })
        await Bun.write(join(SHOTS, `${name}.png`), Buffer.from(picture.data, 'base64'))
    }
    /** The point of the canvas under a point of the screen. */
    const under = (now: State, x: number, y: number): { x: number; y: number } => ({
        x: now.view[0] + ((x - now.box.x) / now.box.width) * now.view[2],
        y: now.view[1] + ((y - now.box.y) / now.box.height) * now.view[3]
    })
    const scaleOf = (now: State): number => now.box.width / now.view[2]
    const near = (one: number, two: number, slack: number): boolean => Math.abs(one - two) <= slack
    const rounded = (value: number): string => String(Math.round(value * 100) / 100)

    /** The page of a canvas on a desktop: the wheel zooms, a drag moves, with no press of a button. */
    const checkPage = async (label: string, href: string, pictures: boolean): Promise<void> => {
        await screen(false)
        // The pointer of the page before must not be over the board of this one.
        await mouse('mouseMoved', 2, 2)
        await open(`${href}?mode=dark`)
        const first = await state()
        report(`${label}: the page starts with the static board`, !first.live)
        const x = first.box.x + first.box.width * 0.45
        const y = Math.min(first.box.y + first.box.height * 0.4, 700)
        await mouse('mouseMoved', x - 3, y - 3)
        await mouse('mouseMoved', x, y)
        const waited = await untilLive()
        const hovered = await state()
        report(
            `${label}: a pointer over the board loads the zoom, with no button`,
            hovered.live,
            `${String(waited)} ms`
        )

        const before = under(hovered, x, y)
        for (let turn = 0; turn < 3; turn += 1) await wheel(x, y, -100)
        const zoomed = await state()
        const after = under(zoomed, x, y)
        report(
            `${label}: the wheel zooms in`,
            zoomed.view[2] < hovered.view[2] * 0.7,
            `scale ${rounded(scaleOf(hovered))} to ${rounded(scaleOf(zoomed))}`
        )
        report(
            `${label}: the place under the pointer stays`,
            near(before.x, after.x, zoomed.view[2] * 0.01) &&
                near(before.y, after.y, zoomed.view[3] * 0.01)
        )
        report(
            `${label}: the page does not scroll while the board zooms`,
            zoomed.scroll === hovered.scroll
        )

        await drag(x, y, -160, -90)
        const dragged = await state()
        report(
            `${label}: a drag moves the board`,
            near(dragged.view[0] - zoomed.view[0], 160 / scaleOf(zoomed), 4 / scaleOf(zoomed)) &&
                near(dragged.view[1] - zoomed.view[1], 90 / scaleOf(zoomed), 4 / scaleOf(zoomed)),
            `${rounded(dragged.view[0] - zoomed.view[0])} px of the canvas for 160 px of the screen`
        )

        // A drag that starts on a card, and on a link of a card.
        await evaluate(`document.querySelector('[data-canvas-action="fit"]').click()`)
        await wait(300)
        const card =
            (await placeOf('.canvas-node-note foreignObject, .canvas-node-text foreignObject')) ??
            (await placeOf('foreignObject'))
        if (card === null) {
            report(`${label}: a card shows in the box`, false)
        } else {
            // Close enough to read: the picture of the report, and a card that is large under the pointer.
            for (let turn = 0; turn < 30 && scaleOf(await state()) < 0.95; turn += 1) {
                await wheel(card.x, card.y, -100)
            }
            if (pictures) await shot('gesture-zoomed')
            const onCard = await state()
            await drag(card.x, card.y, 140, 70)
            const moved = await state()
            report(
                `${label}: a drag that starts on a card moves the board`,
                near(onCard.view[0] - moved.view[0], 140 / scaleOf(onCard), 4 / scaleOf(onCard)),
                `scale ${rounded(scaleOf(onCard))}`
            )
            if (pictures) await shot('gesture-panned')
        }
        const link = await placeOf('foreignObject a[href]')
        if (link === null) {
            report(`${label}: a link of a card shows in the box`, true, 'none here: not checked')
        } else {
            await evaluate('window.clicks = []')
            const onLink = await state()
            await drag(link.x, link.y, -120, -60)
            const moved = await state()
            const opened =
                await evaluate<{ link: string | null; prevented: boolean }[]>('window.clicks')
            report(
                `${label}: a drag that starts on a link moves the board and opens nothing`,
                moved.view[0] > onLink.view[0] &&
                    opened.every((each) => each.link === null || each.prevented),
                JSON.stringify(opened.length)
            )
            const again = await placeOf('foreignObject a[href]')
            if (again !== null) {
                await evaluate('window.clicks = []')
                await click(again.x, again.y)
                const clicks =
                    await evaluate<{ link: string | null; prevented: boolean }[]>('window.clicks')
                report(
                    `${label}: a click on a link of a card still opens it`,
                    clicks.length === 1 &&
                        typeof clicks[0]?.link === 'string' &&
                        !clicks[0].prevented
                )
            }
        }

        // The keys, with the focus on the board.
        await evaluate(`document.querySelector('[data-canvas-view]').focus()`)
        await key('0', 48)
        const whole = await state()
        // In its box, the view of the whole canvas is at least as wide as the frame of the canvas.
        report(
            `${label}: the key 0 shows the whole canvas`,
            whole.view[2] >= first.view[2] - 0.5 && whole.view[3] >= first.view[3] - 0.5
        )
        await key('+', 187)
        const closer = await state()
        report(`${label}: the key + zooms in`, closer.view[2] < whole.view[2])
        await key('ArrowRight', 39)
        const right = await state()
        report(`${label}: an arrow key moves the board`, right.view[0] > closer.view[0])
        await key('0', 48)

        // The end of the range: the wheel is for the page.
        const scrollable = await evaluate<boolean>(
            'document.documentElement.scrollHeight > innerHeight + 200'
        )
        const atWhole = await state()
        for (let turn = 0; turn < 3; turn += 1) await wheel(x, y, 100)
        const out = await state()
        report(
            `${label}: at the whole canvas, a turn down scrolls the page`,
            out.view[2] === atWhole.view[2] && (!scrollable || out.scroll > atWhole.scroll),
            scrollable
                ? `the page moved ${rounded(out.scroll - atWhole.scroll)} px`
                : 'the page is too short to scroll'
        )
        await evaluate('window.scrollTo(0, 0)')
        await wait(200)
        const top = await state()
        await wheel(200, 60, 100)
        const outside = await state()
        report(
            `${label}: a wheel outside the board leaves the board as it is`,
            outside.view[2] === top.view[2]
        )
    }

    /** A canvas in the text of a note: the wheel scrolls the page, unless the board has the focus or Ctrl is held. */
    const checkEmbed = async (label: string, href: string): Promise<void> => {
        await screen(false)
        await open(`${href}${href.includes('?') ? '&' : '?'}mode=dark`)
        await evaluate(
            `document.querySelector('[data-canvas-view]').scrollIntoView({ block: 'center', behavior: 'instant' })`
        )
        await wait(400)
        const first = await state()
        const x = first.box.x + first.box.width / 2
        const y = first.box.y + first.box.height / 2
        await mouse('mouseMoved', x - 3, y - 3)
        await mouse('mouseMoved', x, y)
        await untilLive()
        const hovered = await state()
        await wheel(x, y, -100)
        await wheel(x, y, -100)
        const scrolled = await state()
        report(
            `${label}: with no focus, the wheel scrolls the page and the board stays`,
            scrolled.view[2] === hovered.view[2] && scrolled.scroll < hovered.scroll,
            `the page moved ${rounded(scrolled.scroll - hovered.scroll)} px`
        )
        await evaluate(
            `document.querySelector('[data-canvas-view]').scrollIntoView({ block: 'center', behavior: 'instant' })`
        )
        await wait(400)
        const centred = await state()
        const cy = centred.box.y + centred.box.height / 2
        await wheel(x, cy, -100, 2)
        const control = await state()
        report(
            `${label}: with the control key, the wheel zooms`,
            control.view[2] < centred.view[2] && control.scroll === centred.scroll
        )
        await drag(x, cy, -100, -50)
        const dragged = await state()
        report(`${label}: a drag moves the board`, dragged.view[0] > control.view[0])
        report(`${label}: a press on the board gives it the focus`, dragged.focused)
        await wheel(x, cy, -100)
        const focused = await state()
        report(
            `${label}: with the focus, the wheel zooms`,
            focused.view[2] < dragged.view[2] && focused.scroll === dragged.scroll
        )
    }

    /** A phone: two fingers move and zoom the board, one finger scrolls the page. */
    const checkPhone = async (label: string, path: string): Promise<void> => {
        await screen(true)
        await open(path)
        await evaluate(
            `document.querySelector('[data-canvas-view]').scrollIntoView({ block: 'center', behavior: 'instant' })`
        )
        await wait(400)
        const waited = await untilLive()
        const first = await state()
        report(
            `${label}: a board in view loads the zoom, with no touch`,
            first.live,
            `${String(waited)} ms`
        )
        const x = first.box.x + first.box.width / 2
        const y = first.box.y + first.box.height / 2
        await touch('touchStart', [
            { x: x - 40, y },
            { x: x + 40, y }
        ])
        for (let step = 1; step <= 6; step += 1) {
            await touch('touchMove', [
                { x: x - 40 - step * 10, y },
                { x: x + 40 + step * 10, y }
            ])
        }
        await wait(500)
        const pinched = await state()
        report(
            `${label}: a pinch zooms the board`,
            pinched.view[2] < first.view[2] * 0.7 && pinched.scroll === first.scroll,
            `scale ${rounded(scaleOf(first))} to ${rounded(scaleOf(pinched))}`
        )
        for (let step = 1; step <= 6; step += 1) {
            await touch('touchMove', [
                { x: x - 100 - step * 8, y: y - step * 6 },
                { x: x + 100 - step * 8, y: y - step * 6 }
            ])
        }
        await touch('touchEnd', [])
        await wait(200)
        const panned = await state()
        report(
            `${label}: two fingers move the board`,
            panned.view[0] > pinched.view[0] &&
                panned.view[1] > pinched.view[1] &&
                near(panned.view[2], pinched.view[2], pinched.view[2] * 0.02)
        )
        const scrollable = await evaluate<boolean>(
            'document.documentElement.scrollHeight > innerHeight + scrollY + 150'
        )
        // Only where the page can scroll: headless Chrome takes no touch on the next
        // page after a swipe on a page that cannot.
        if (scrollable) {
            await touch('touchStart', [{ x, y }])
            for (let step = 1; step <= 10; step += 1) {
                await touch('touchMove', [{ x, y: y - step * 15 }])
            }
            await touch('touchEnd', [])
            await wait(500)
        }
        const swiped = await state()
        report(
            `${label}: one finger scrolls the page and the board stays`,
            (!scrollable || swiped.scroll > panned.scroll) &&
                swiped.view[0] === panned.view[0] &&
                swiped.view[1] === panned.view[1],
            scrollable
                ? `the page moved ${rounded(swiped.scroll - panned.scroll)} px`
                : 'the page is too short to scroll'
        )
    }

    const pages = (await (await fetch(`${SITE}/-/pages.json`)).json()) as Page[]
    const canvases = pages.filter((page) => page.kind === 'canvas')
    const invented = canvases.filter((page) => !page.extra)
    const [sample] = invented
    if (sample === undefined) throw new Error('the server has no canvas')
    /** Runs a group of checks in its browser, unless `--only=<text>` names other ones. */
    const group = async (
        label: string,
        browser: string,
        checks: (label: string) => Promise<void>
    ): Promise<void> => {
        if (browser === session && label.includes(only)) await checks(label)
    }
    for (const page of invented) {
        await group(`invented, ${String(page.width)} px`, 'desktop', (label) =>
            checkPage(label, page.href, false)
        )
    }
    await group('invented embed', 'desktop', (label) => checkEmbed(label, `${sample.href}?embed=1`))
    await group('invented, phone', 'phone-1', (label) =>
        checkPhone(label, `${sample.href}?view=board`)
    )
    await group('invented embed, phone', 'phone-2', (label) =>
        checkPhone(label, `${sample.href}?embed=1`)
    )
    if (extra) {
        const real = canvases.filter((page) => page.extra).sort((one, two) => one.width - two.width)
        const smallest = real[0]
        const largest = real.at(-1)
        if (smallest === undefined || largest === undefined) throw new Error('no second vault')
        await group(`largest of the vault, ${String(largest.width)} px`, 'desktop', (label) =>
            checkPage(label, largest.href, true)
        )
        await group(`smallest of the vault, ${String(smallest.width)} px`, 'desktop', (label) =>
            checkPage(label, smallest.href, false)
        )
        await group('largest of the vault, embed', 'desktop', (label) =>
            checkEmbed(label, `${largest.href}?embed=1`)
        )
        await group('smallest of the vault, embed', 'desktop', (label) =>
            checkEmbed(label, `${smallest.href}?embed=1`)
        )
        await group('largest of the vault, phone', 'phone-3', (label) =>
            checkPhone(label, `${largest.href}?view=board`)
        )
        await group('largest of the vault, embed, phone', 'phone-4', (label) =>
            checkPhone(label, `${largest.href}?embed=1`)
        )
    }
    socket.close()
} finally {
    chrome.kill()
}
process.exit(failures === 0 ? 0 : 1)
