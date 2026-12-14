import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Window } from 'happy-dom'
import { LEGACY_DISMISS_KEY, NEWSLETTER_KEY } from './bar.ts'
import {
    EXIT_DWELL_MS,
    EXIT_KEY,
    EXIT_MEDIA,
    EXIT_PAUSE_MS,
    EXIT_SHARE,
    exitOpens,
    seenShare,
    startBlockAndExitPopup,
    type ExitMoment
} from './exit-popup.ts'
import { EXIT_POSITION, HOME_POSITION, MESSAGES, SIGNUP_EVENT } from './signup.ts'

// The subscribe block and the exit popup of the home page (issue 200,
// decisions 2 to 5 of the author): the rules of the popup without the DOM,
// then the block and the popup in happy-dom, with a fake network, a clock
// that the test drives and a media query that the test answers.

const DAY = 24 * 60 * 60 * 1000

/** A desktop reader who saw nothing yet, 1 s after the page started. */
function moment(change: Partial<ExitMoment> = {}): ExitMoment {
    return {
        desktop: true,
        closed: false,
        lastShown: undefined,
        now: 1_000,
        startedAt: 0,
        seen: 0,
        ...change
    }
}

describe('the rules of the exit popup', () => {
    test('take the rules of the main site: half the page or 25 s, a desktop, once in 7 days', () => {
        expect(EXIT_SHARE).toBe(0.5)
        expect(EXIT_DWELL_MS).toBe(25_000)
        expect(EXIT_PAUSE_MS).toBe(7 * DAY)
        expect(EXIT_MEDIA).toBe('(hover: hover) and (pointer: fine)')
    })

    test('open after half the page, or after 25 s on the page, not before', () => {
        expect(exitOpens(moment())).toBe(false)
        expect(exitOpens(moment({ seen: 0.49 }))).toBe(false)
        expect(exitOpens(moment({ seen: 0.5 }))).toBe(true)
        expect(exitOpens(moment({ now: 24_999 }))).toBe(false)
        expect(exitOpens(moment({ now: 25_000 }))).toBe(true)
    })

    test('never open on a touch screen, or after a signup or a dismissal', () => {
        const ready = { seen: 1, now: 60_000 }
        expect(exitOpens(moment({ ...ready, desktop: false }))).toBe(false)
        expect(exitOpens(moment({ ...ready, closed: true }))).toBe(false)
    })

    test('open at most once in 7 days', () => {
        const shown = 10 * DAY
        const ready = { seen: 1, startedAt: shown, lastShown: shown }
        expect(exitOpens(moment({ ...ready, now: shown + 7 * DAY - 1 }))).toBe(false)
        expect(exitOpens(moment({ ...ready, now: shown + 7 * DAY }))).toBe(true)
    })

    test('take a last opening in the future (a clock moved back) as expired', () => {
        const now = 43 * DAY
        expect(exitOpens(moment({ seen: 1, startedAt: now, now, lastShown: 400 * DAY }))).toBe(true)
    })

    test('count the share of the page that the bottom of the screen passed', () => {
        expect(seenShare({ scrollTop: 0, viewportHeight: 800, pageHeight: 3_200 })).toBe(0.25)
        expect(seenShare({ scrollTop: 800, viewportHeight: 800, pageHeight: 3_200 })).toBe(0.5)
        // A page that the screen holds whole: all of it is seen.
        expect(seenShare({ scrollTop: 0, viewportHeight: 800, pageHeight: 600 })).toBe(1)
    })
})

/**
 * The hooks of a place that the script reads, and nothing else: the markup
 * itself is the one of `components/HomeNewsletter.astro`, which only the build
 * of Astro renders (`build.spec.ts` and the browser tests read it). The form
 * waits `invisible` until its script runs, as the component writes it.
 */
function place(name: typeof HOME_POSITION | typeof EXIT_POSITION): string {
    const content = `
        <h2>Turn Information Overload into Clear Thinking</h2>
        <form class="newsletter-form invisible" data-newsletter-form>
            <label><span>Your email address</span><input type="email" name="email" /></label>
            <button type="submit">Subscribe</button>
        </form>
        <p role="status" data-newsletter-message></p>
        <a href="https://store.example/knowii">Or go deeper with Knowii</a>`
    return name === HOME_POSITION
        ? `<section data-subscribe="${name}">${content}</section>`
        : `<dialog data-subscribe="${name}"><div>
              <button type="button" aria-label="Close" data-subscribe-close>x</button>${content}
              <button type="button" data-subscribe-dismiss>Don't show this again</button>
           </div></dialog>`
}

let window: Window
let document: Document
let clock: number
let desktop: boolean
let events: unknown[][]
let calls: string[]
let answers: (Response | Error | Promise<Response>)[]
const GLOBALS = ['Element', 'HTMLElement'] as const

/** A page of the home page in a new window. */
function openWindow(): void {
    window = new Window({ url: 'https://notes.dsebastien.net/' })
    document = window.document as unknown as Document
    document.body.innerHTML = `<a href="/-/search" id="before">Search</a>${place(HOME_POSITION)}${place(EXIT_POSITION)}`
    for (const name of GLOBALS) Object.assign(globalThis, { [name]: window[name] })
    Object.assign(window, {
        matchMedia: (query: string) => ({
            matches: query === EXIT_MEDIA && desktop,
            addEventListener: () => undefined,
            removeEventListener: () => undefined
        }),
        plausible: (...args: unknown[]) => {
            events.push(args)
        }
    })
}

beforeEach(() => {
    clock = 0
    desktop = true
    events = []
    calls = []
    answers = []
    openWindow()
})

/** The next visit of the reader: a new page, with the local storage of the browser. */
async function nextVisit(): Promise<void> {
    const kept = Object.entries(window.localStorage)
    await window.happyDOM.close()
    openWindow()
    for (const [key, value] of kept) window.localStorage.setItem(key, String(value))
}

afterEach(async () => {
    for (const name of GLOBALS) Reflect.deleteProperty(globalThis, name)
    await window.happyDOM.close()
})

/** A fake network: each call takes the next answer. */
function fetcher(input: string | URL | Request): Promise<Response> {
    calls.push(input instanceof Request ? input.url : input.toString())
    const answer = answers.shift()
    if (answer === undefined) return Promise.reject(new Error('no more answers'))
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)
}

/** An answer of the service that the test gives when it wants. */
function later(): { answer: Promise<Response>; give: (response: Response) => void } {
    let give = (_response: Response): void => undefined
    const answer = new Promise<Response>((resolve) => {
        give = resolve
    })
    return { answer, give }
}

/** The service sends the mail of a signup. */
function sends(): void {
    answers.push(new Response('a-token'), new Response('{}', { status: 201 }))
}

function start(): void {
    startBlockAndExitPopup(document, window as unknown as globalThis.Window, {
        now: () => clock,
        fetcher: fetcher as typeof fetch,
        // The frame of a scroll runs at once: the test has no frames.
        frame: (read) => {
            read(0)
            return 0
        }
    })
}

/** The block of the home page. */
function block(): HTMLElement {
    return within(`[data-subscribe="${HOME_POSITION}"]`, document)
}

function dialog(): HTMLDialogElement {
    const found = document.querySelector<HTMLDialogElement>(
        `dialog[data-subscribe="${EXIT_POSITION}"]`
    )
    if (found === null) throw new Error('no popup')
    return found
}

function within(selector: string, box: ParentNode): HTMLElement {
    const found = box.querySelector<HTMLElement>(selector)
    if (found === null) throw new Error(`no ${selector}`)
    return found
}

/** The mouse leaves the page: toward the top by default. */
function leave(clientY = 0, relatedTarget: Element | null = null): void {
    document.dispatchEvent(
        new window.MouseEvent('mouseout', {
            bubbles: true,
            clientY,
            relatedTarget: relatedTarget as never
        }) as unknown as Event
    )
}

/** The reader scrolled to a share of a page of 3,200 px on a screen of 800. */
function scrollTo(share: number): void {
    Object.defineProperty(document.documentElement, 'scrollHeight', {
        configurable: true,
        value: 3_200
    })
    for (const [name, value] of [
        ['innerHeight', 800],
        ['scrollY', share * 3_200 - 800]
    ] as const) {
        Object.defineProperty(window, name, { configurable: true, value })
    }
    window.dispatchEvent(new window.Event('scroll'))
}

function key(target: Element, name: string, shiftKey = false): KeyboardEvent {
    const event = new window.KeyboardEvent('keydown', {
        key: name,
        shiftKey,
        bubbles: true,
        cancelable: true
    }) as unknown as KeyboardEvent
    target.dispatchEvent(event)
    return event
}

async function settle(): Promise<void> {
    for (let turn = 0; turn < 10; turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0))
    }
}

/** Fills the form of a box and sends it, with no wait for the answer. */
function submitIn(box: ParentNode): void {
    const field = within('input[type="email"]', box) as HTMLInputElement
    field.value = 'reader@example.com'
    within('form', box).dispatchEvent(
        new window.Event('submit', { bubbles: true, cancelable: true }) as unknown as Event
    )
}

/** Fills the form of a box and sends it. */
async function signUpIn(box: ParentNode): Promise<void> {
    submitIn(box)
    await settle()
}

/** A press of the pointer on an element, then the click that the browser gives where it ends. */
function press(down: Element, click: HTMLElement): void {
    down.dispatchEvent(new window.Event('pointerdown', { bubbles: true }) as unknown as Event)
    click.click()
}

/** The open popup on a page that the reader passed. */
function openPopup(): void {
    start()
    scrollTo(1)
    leave()
    expect(dialog().open).toBe(true)
}

describe('the exit popup of the home page', () => {
    test('opens on a mouse exit toward the top after half the page, with the focus in its field', () => {
        start()
        leave()
        expect(dialog().open).toBe(false)
        scrollTo(0.4)
        leave()
        expect(dialog().open).toBe(false)
        scrollTo(0.5)
        // A move to another element, or out at the side, is no exit toward the top.
        leave(0, document.body)
        leave(300)
        expect(dialog().open).toBe(false)
        clock = 5_000
        leave()
        expect(dialog().open).toBe(true)
        expect(document.activeElement).toBe(within('input[type="email"]', dialog()))
        expect(window.localStorage.getItem(EXIT_KEY)).toBe('5000')
    })

    test('opens after 25 s on the page with no scroll', () => {
        start()
        clock = 24_999
        leave()
        expect(dialog().open).toBe(false)
        clock = 25_000
        leave()
        expect(dialog().open).toBe(true)
    })

    test('never opens on a touch screen', () => {
        desktop = false
        start()
        scrollTo(1)
        clock = 60_000
        leave()
        expect(dialog().open).toBe(false)
        expect(window.localStorage.getItem(EXIT_KEY)).toBeNull()
    })

    test('opens once on a page, and once in 7 days', async () => {
        start()
        clock = 30_000
        leave()
        dialog().close()
        leave()
        expect(dialog().open).toBe(false)

        // The next visit, within 7 days.
        await nextVisit()
        clock = 30_000 + 7 * DAY - 1
        start()
        scrollTo(1)
        leave()
        expect(dialog().open).toBe(false)

        await nextVisit()
        clock = 30_000 + 7 * DAY
        start()
        scrollTo(1)
        leave()
        expect(dialog().open).toBe(true)
    })

    for (const [why, key, value] of [
        ['a signup', NEWSLETTER_KEY, 'signed-up'],
        ['a dismissal of the bar', NEWSLETTER_KEY, 'dismissed'],
        ['a dismissal on the current site', LEGACY_DISMISS_KEY, 'true']
    ] as const) {
        test(`never opens after ${why}`, () => {
            window.localStorage.setItem(key, value)
            start()
            scrollTo(1)
            clock = 60_000
            leave()
            expect(dialog().open).toBe(false)
        })
    }

    test('closes with Escape, its button and the backdrop, and gives the focus back', async () => {
        const closes = [
            () => key(within('input[type="email"]', dialog()), 'Escape'),
            () => {
                within('[data-subscribe-close]', dialog()).click()
            },
            () => {
                press(dialog(), dialog())
            }
        ]
        for (const close of closes) {
            await nextVisit()
            window.localStorage.removeItem(EXIT_KEY)
            start()
            const link = within('#before', document)
            link.focus()
            scrollTo(1)
            leave()
            expect(dialog().open).toBe(true)
            close()
            expect(dialog().open).toBe(false)
            expect(document.activeElement).toBe(link)
        }
    })

    test('a click inside the popup does not close it, nor a drag from inside that ends on the backdrop', () => {
        openPopup()
        within('h2', dialog()).click()
        expect(dialog().open).toBe(true)
        // A selection of the text of the field that ends outside the panel.
        press(within('input[type="email"]', dialog()), dialog())
        expect(dialog().open).toBe(true)
    })

    test('a pinned drawer of the folders, a dialog that is not modal, does not stop it', () => {
        document.body.insertAdjacentHTML('afterbegin', '<dialog open data-pinned></dialog>')
        openPopup()
    })

    test('does not open while the reader is in a subscribe box, or while a signup runs', () => {
        start()
        scrollTo(1)
        within('input[type="email"]', block()).focus()
        leave()
        expect(dialog().open).toBe(false)
        answers.push(later().answer)
        submitIn(block())
        within('#before', document).focus()
        leave()
        expect(dialog().open).toBe(false)
    })

    test('keeps the keys inside: no palette and no key of the page under it', () => {
        openPopup()
        const heard: string[] = []
        document.addEventListener('keydown', (event) => {
            heard.push(event.key)
        })
        const field = within('input[type="email"]', dialog())
        for (const name of ['k', '/', 'g']) {
            field.dispatchEvent(
                new window.KeyboardEvent('keydown', {
                    key: name,
                    ctrlKey: name === 'k',
                    bubbles: true,
                    cancelable: true
                }) as unknown as Event
            )
        }
        expect(heard).toEqual([])
    })

    test('stays open while its signup runs, and then shows the result', async () => {
        openPopup()
        const { answer, give } = later()
        answers.push(new Response('a-token'), answer)
        submitIn(dialog())
        await settle()
        key(within('input[type="email"]', dialog()), 'Escape')
        within('[data-subscribe-close]', dialog()).click()
        press(dialog(), dialog())
        expect(dialog().open).toBe(true)
        give(new Response('{}', { status: 201 }))
        await settle()
        expect(within('[data-newsletter-message]', dialog()).textContent).toBe(MESSAGES.sent)
        key(within('[data-newsletter-message]', dialog()), 'Escape')
        expect(dialog().open).toBe(false)
    })

    test('keeps the focus inside: Tab after the last control goes to the first, and back', () => {
        start()
        scrollTo(1)
        leave()
        const first = within('[data-subscribe-close]', dialog())
        const last = within('[data-subscribe-dismiss]', dialog())
        last.focus()
        expect(key(last, 'Tab').defaultPrevented).toBe(true)
        expect(document.activeElement).toBe(first)
        expect(key(first, 'Tab', true).defaultPrevented).toBe(true)
        expect(document.activeElement).toBe(last)
        // Between them, Tab is the one of the browser.
        const field = within('input[type="email"]', dialog())
        field.focus()
        expect(key(field, 'Tab').defaultPrevented).toBe(false)
    })

    test('"Don\'t show this again" closes it and keeps the bar closed too', () => {
        start()
        scrollTo(1)
        leave()
        within('[data-subscribe-dismiss]', dialog()).click()
        expect(dialog().open).toBe(false)
        expect(window.localStorage.getItem(NEWSLETTER_KEY)).toBe('dismissed')
    })
})

describe('the work of the script of the home page', () => {
    /** The listeners of the scroll and of the mouse that the page holds now. */
    function watch(): { held: () => string[] } {
        const held = new Map<string, number>()
        const count = (type: string, step: number): void => {
            if (type === 'scroll' || type === 'mouseout')
                held.set(type, (held.get(type) ?? 0) + step)
        }
        for (const target of [window, document] as EventTarget[]) {
            const add = target.addEventListener.bind(target)
            const remove = target.removeEventListener.bind(target)
            Object.assign(target, {
                addEventListener: (type: string, ...rest: [never, never?]) => {
                    count(type, 1)
                    add(type, ...rest)
                },
                removeEventListener: (type: string, ...rest: [never, never?]) => {
                    count(type, -1)
                    remove(type, ...rest)
                }
            })
        }
        return {
            held: () => [...held].filter(([, number]) => number > 0).map(([type]) => type)
        }
    }

    test('listens to nothing when the memory says closed, and the block still signs up', async () => {
        window.localStorage.setItem(NEWSLETTER_KEY, 'dismissed')
        const listeners = watch()
        start()
        expect(listeners.held()).toEqual([])
        sends()
        await signUpIn(block())
        expect(events).toEqual([[SIGNUP_EVENT, { props: { position: HOME_POSITION } }]])
    })

    test('stops listening once the popup opened, or after a signup', async () => {
        let listeners = watch()
        openPopup()
        expect(listeners.held()).toEqual([])

        await nextVisit()
        listeners = watch()
        start()
        expect(listeners.held().sort()).toEqual(['mouseout', 'scroll'])
        sends()
        await signUpIn(block())
        expect(listeners.held()).toEqual([])
    })

    test('reads the scroll once a frame', () => {
        const frames: ((time: number) => void)[] = []
        startBlockAndExitPopup(document, window as unknown as globalThis.Window, {
            now: () => clock,
            frame: (read) => frames.push(read)
        })
        scrollTo(0.6)
        scrollTo(0.6)
        expect(frames).toHaveLength(1)
        leave()
        expect(dialog().open).toBe(false)
        frames[0]?.(0)
        leave()
        expect(dialog().open).toBe(true)
    })

    test('a storage that the browser blocks breaks nothing', async () => {
        Object.defineProperty(window, 'localStorage', {
            configurable: true,
            get: () => {
                throw new Error('blocked')
            }
        })
        openPopup()
        sends()
        await signUpIn(dialog())
        expect(within('[data-newsletter-message]', dialog()).textContent).toBe(MESSAGES.sent)
        within('[data-subscribe-dismiss]', dialog()).click()
        expect(dialog().open).toBe(false)
    })
})

describe('the signups of the home page', () => {
    test('a form shows once its script took it over, never before', () => {
        expect(within('form', block()).classList.contains('invisible')).toBe(true)
        start()
        expect(within('form', block()).classList.contains('invisible')).toBe(false)
        expect(within('form', dialog()).classList.contains('invisible')).toBe(false)
    })

    test('the block signs up through the service, sends newsletter_signup with home, and stops the popup', async () => {
        start()
        sends()
        const home = block()
        await signUpIn(home)
        expect(calls).toEqual([
            'https://www.dsebastien.net/members/api/integrity-token/',
            'https://www.dsebastien.net/members/api/send-magic-link'
        ])
        expect(within('[data-newsletter-message]', home).textContent).toBe(MESSAGES.sent)
        expect(within('form', home).hidden).toBe(true)
        expect(events).toEqual([[SIGNUP_EVENT, { props: { position: HOME_POSITION } }]])
        expect(window.localStorage.getItem(NEWSLETTER_KEY)).toBe('signed-up')
        scrollTo(1)
        clock = 60_000
        leave()
        expect(dialog().open).toBe(false)
    })

    test('a failed signup shows its error, keeps the form, and sends no event', async () => {
        start()
        answers.push(new Error('offline'))
        const home = block()
        await signUpIn(home)
        const message = within('[data-newsletter-message]', home)
        expect(message.textContent).toBe(MESSAGES.failed)
        expect(message.dataset['kind']).toBe('error')
        expect(within('form', home).hidden).toBe(false)
        expect(document.activeElement).toBe(within('input[type="email"]', home))
        expect(events).toEqual([])
        expect(window.localStorage.getItem(NEWSLETTER_KEY)).toBeNull()
    })

    test('"already subscribed" closes the popup for good, with no event', async () => {
        start()
        answers.push(
            new Response('a-token'),
            Response.json({ errors: [{ message: 'Member already exists' }] }, { status: 400 })
        )
        await signUpIn(block())
        expect(events).toEqual([])
        expect(window.localStorage.getItem(NEWSLETTER_KEY)).toBe('signed-up')
    })

    test('the popup signs up with the position exit, and keeps the focus inside', async () => {
        start()
        scrollTo(1)
        leave()
        sends()
        await signUpIn(dialog())
        expect(events).toEqual([[SIGNUP_EVENT, { props: { position: EXIT_POSITION } }]])
        expect(dialog().open).toBe(true)
        expect(dialog().contains(document.activeElement)).toBe(true)
    })
})
