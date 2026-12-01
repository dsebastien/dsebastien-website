import { afterEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { SERVICE_WORKER_PATH } from '@dsebastien-website/resolver'
import { installItemScript } from '../appearance.ts'
import { install, INSTALL_STEPS, installOffer } from './install.ts'
import { lateImport, REGISTER_DELAY, SERVICE_WORKER, startPwa } from './start.ts'

// The page side of the PWA (issue 109, R118): the service worker is
// registered a few seconds after the page shows, and the site offers to install itself
// only when the browser can (`beforeinstallprompt`), or with the two steps
// of iOS. No banner. The loader holds the registration and the catcher of
// the event only (`start.ts`); the palette (`install.ts`) and the script of
// the Appearance panel (`installItemScript`) read the offer. A DOM test with
// a fake browser.

/** The Appearance panel of a phone, with the place of the install item (issue 138). */
const PAGE = `
    <div data-appearance-panel>
        <div data-install hidden>
            <button type="button" data-install-button>Install the site as an app</button>
            <p data-install-steps hidden>${INSTALL_STEPS}</p>
        </div>
    </div>`

interface Browser {
    readonly window: Window
    readonly document: Document
    readonly registered: { url: string; scope: string }[]
    /** The timers that the page asked for, not run yet. */
    readonly waiting: { wait: number; run: () => void }[]
}

const windows: Window[] = []

afterEach(async () => {
    for (const window of windows.splice(0)) await window.happyDOM.close()
})

/** A browser on a page of the site, with a user agent and a mode of display. */
function browser(
    options: {
        agent?: string
        standalone?: boolean
        worker?: boolean
        touch?: number
        platform?: string
    } = {}
): Browser {
    const window = new Window({
        url: 'https://notes.dsebastien.net/10+Garden/Rain+barrel',
        ...(options.agent === undefined
            ? {}
            : { settings: { navigator: { userAgent: options.agent } } })
    })
    windows.push(window)
    const document = window.document as unknown as Document
    document.body.innerHTML = PAGE
    const registered: { url: string; scope: string }[] = []
    const navigator = window.navigator as unknown as Record<string, unknown>
    if (options.worker !== false) {
        Object.defineProperty(navigator, 'serviceWorker', {
            value: {
                register: (url: string, settings: { scope: string }) => {
                    registered.push({ url, scope: settings.scope })
                    return Promise.resolve({})
                }
            }
        })
    }
    if (options.standalone !== undefined) {
        Object.defineProperty(navigator, 'standalone', { value: options.standalone })
    }
    Object.defineProperty(navigator, 'maxTouchPoints', { value: options.touch ?? 0 })
    if (options.platform !== undefined) {
        Object.defineProperty(navigator, 'platform', { value: options.platform })
    }
    const waiting: Browser['waiting'] = []
    Object.assign(window, {
        setTimeout: (run: () => void, wait = 0) => waiting.push({ wait, run })
    })
    return { window, document, registered, waiting }
}

/** Runs the first timer that the page waits for, and says how long it was. */
function next({ waiting }: Browser): number | undefined {
    const first = waiting.shift()
    first?.run()
    return first?.wait
}

const win = (page: Browser): globalThis.Window => page.window as unknown as globalThis.Window

/** Starts a page: the script of the panel at the end of the body, then the loader. */
function start(page: Browser, late: () => void = () => undefined): void {
    ;(page.window as unknown as { eval(code: string): void }).eval(installItemScript)
    startPwa(win(page), late)
}

/** The page as `load` finds it: shown, with every file. */
function loaded({ window, document }: Browser): void {
    Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true })
    window.dispatchEvent(new window.Event('load'))
}

/** The event of a browser that can install the site, with what its prompt did. */
function installable(window: Window): { event: Event; prompts: () => number } {
    let prompts = 0
    const event = new window.Event('beforeinstallprompt', { cancelable: true })
    Object.assign(event, {
        prompt: () => {
            prompts += 1
            return Promise.resolve({ outcome: 'accepted' })
        }
    })
    return { event: event as unknown as Event, prompts: () => prompts }
}

const item = (document: Document): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-install]')
const steps = (document: Document): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-install-steps]')

const IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
const MAC =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'

describe('the service worker', () => {
    test('is the one of the resolver', () => {
        expect(SERVICE_WORKER).toBe(SERVICE_WORKER_PATH)
    })

    // The install of the worker fetches and stores the shell: on a phone it
    // must not share the processor with the late work of the page (the
    // music and its diagrams, which come after `load`), so it waits (R57).
    test('is registered for the whole site a few seconds after the page shows, not before', () => {
        const page = browser()
        start(page)
        expect(page.waiting).toEqual([])
        loaded(page)
        expect(page.registered).toEqual([])
        expect(next(page)).toBe(REGISTER_DELAY)
        expect(page.registered).toEqual([{ url: SERVICE_WORKER_PATH, scope: '/' }])
        expect(page.waiting).toEqual([])
    })

    test('waits the same way when the page has already shown', () => {
        const page = browser()
        Object.defineProperty(page.document, 'readyState', { value: 'complete' })
        start(page)
        expect(page.registered).toEqual([])
        expect(next(page)).toBe(REGISTER_DELAY)
        expect(page.registered).toEqual([{ url: SERVICE_WORKER_PATH, scope: '/' }])
    })

    // Issue 153 (R127): the motion of the site comes in the same step, with
    // no wait: no byte of it loads with the page.
    test('the motion of the site is imported when the page shows, not before', () => {
        for (const shown of [false, true]) {
            const page = browser()
            if (shown) Object.defineProperty(page.document, 'readyState', { value: 'complete' })
            let imports = 0
            start(page, () => {
                imports += 1
            })
            expect(imports).toBe(shown ? 1 : 0)
            if (!shown) loaded(page)
            expect(imports).toBe(1)
        }
    })

    test('a motion file that fails to load leaves no error of the page', async () => {
        const unhandled: unknown[] = []
        const note: NodeJS.UnhandledRejectionListener = (reason) => {
            unhandled.push(reason)
        }
        process.on('unhandledRejection', note)
        try {
            let loads = 0
            lateImport(() => {
                loads += 1
                return Promise.reject(new Error('404: the file of an older release'))
            })()
            await new Promise((resolve) => setTimeout(resolve, 20))
            expect(loads).toBe(1)
            expect(unhandled).toEqual([])
        } finally {
            ;(process as NodeJS.EventEmitter).removeListener('unhandledRejection', note)
        }
    })

    test('waits a few seconds at most, so a short visit still gets it', () => {
        expect(REGISTER_DELAY).toBeGreaterThanOrEqual(2_000)
        expect(REGISTER_DELAY).toBeLessThanOrEqual(5_000)
    })

    test('is nothing in a browser without service workers', () => {
        const page = browser({ worker: false })
        start(page)
        expect(() => {
            loaded(page)
            while (next(page) !== undefined);
        }).not.toThrow()
    })
})

describe('the offer to install the site', () => {
    test('is none until the browser says that it can install the site', () => {
        const page = browser()
        start(page)
        expect(installOffer(win(page))).toBeUndefined()
        expect(item(page.document)?.hidden).toBe(true)
    })

    test('takes the prompt of the browser, with no banner, and shows the item of the panel', () => {
        const page = browser()
        start(page)
        const { event } = installable(page.window)
        page.window.dispatchEvent(event as never)
        expect(event.defaultPrevented).toBe(true)
        expect(installOffer(win(page))).toBe('prompt')
        expect(item(page.document)?.hidden).toBe(false)
        expect(steps(page.document)?.hidden).toBe(true)
    })

    test('runs the prompt once, then is gone until the browser offers it again', async () => {
        const page = browser()
        start(page)
        const { event, prompts } = installable(page.window)
        page.window.dispatchEvent(event as never)
        expect(await install(win(page))).toBeUndefined()
        expect(prompts()).toBe(1)
        expect(installOffer(win(page))).toBeUndefined()
        expect(item(page.document)?.hidden).toBe(true)
        expect(await install(win(page))).toBeUndefined()
        expect(prompts()).toBe(1)
    })

    test('the button of the panel runs the prompt', () => {
        const page = browser()
        start(page)
        const { event, prompts } = installable(page.window)
        page.window.dispatchEvent(event as never)
        page.document.querySelector<HTMLElement>('[data-install-button]')?.click()
        expect(prompts()).toBe(1)
    })

    test('is gone once the site is installed', () => {
        const page = browser()
        start(page)
        page.window.dispatchEvent(installable(page.window).event as never)
        page.window.dispatchEvent(new page.window.Event('appinstalled'))
        expect(installOffer(win(page))).toBeUndefined()
        expect(item(page.document)?.hidden).toBe(true)
    })

    // iOS has no prompt: the item shows the two steps of Safari.
    test.each([
        ['an iPhone', { agent: IPHONE, standalone: false }],
        ['an iPad that names itself a Mac', { agent: MAC, touch: 5, platform: 'MacIntel' }]
    ])('on %s, is the two steps of the Share menu', async (_name, options) => {
        const page = browser(options)
        start(page)
        expect(installOffer(win(page))).toBe('steps')
        expect(item(page.document)?.hidden).toBe(false)
        expect(steps(page.document)?.hidden).toBe(true)
        expect(await install(win(page))).toBe(INSTALL_STEPS)
        page.document.querySelector<HTMLElement>('[data-install-button]')?.click()
        expect(steps(page.document)?.hidden).toBe(false)
        expect(INSTALL_STEPS).toBe(
            'To install the site, tap Share (or …, then Share), then Add to Home Screen.'
        )
    })

    test('is none on a Mac, and in the app on the home screen of an iPhone', () => {
        for (const options of [{ agent: MAC }, { agent: IPHONE, standalone: true }]) {
            const page = browser(options)
            start(page)
            expect(installOffer(win(page))).toBeUndefined()
            expect(item(page.document)?.hidden).toBe(true)
        }
    })
})
