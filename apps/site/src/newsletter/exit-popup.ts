import { isClosed, remember, storageOf } from './bar.ts'
import {
    EXIT_POSITION,
    HOME_POSITION,
    isBusy,
    startSignupForm,
    succeeded,
    type SignupPosition
} from './signup.ts'

// The subscribe block and the exit popup of the home page (issue 200, R151).
// The script of `components/HomeNewsletter.astro`, a module file of the build
// that only the home page loads. Both forms run the one signup code of
// `signup.ts`, with their place, `home` or `exit`.
//
// The popup follows the rules of the main site (`engagement.js` and
// `subscribe-overlay.js` of its theme): a desktop with a mouse only, when the
// mouse leaves the page toward the top, once the reader passed half the page
// or spent 25 s on it, at most once in 7 days and once on a page. It never
// opens after a signup or after "Don't show this again" of the bar or of the
// popup (the one memory of `bar.ts`): then the page listens to nothing. It
// never opens over another modal dialog, while the reader is in a subscribe
// box, or while a signup runs. The time of the last opening is a second key
// of the local storage; no cookie. The popup is a modal `<dialog>`: it closes
// with Escape, its button and a click on the backdrop (a press that starts
// there), but not while its signup runs; it keeps the focus and the keys
// inside while it is open, so no palette opens over it, and gives the focus
// back after. It has no motion. Once it opened, or once the reader signed up,
// the page stops listening. No popup on a timer or on a scroll, and none on a
// note page: the bar does that.

/** The key of the time of the last opening of the popup, in milliseconds since 1970. */
export const EXIT_KEY = 'newsletter-exit'

/** The popup opens at most once in this time: 7 days. */
export const EXIT_PAUSE_MS = 7 * 24 * 60 * 60 * 1000

/** The time on the page after which a mouse exit opens the popup with no scroll. */
export const EXIT_DWELL_MS = 25_000

/** The share of the page that the bottom of the screen must pass before a mouse exit opens the popup. */
export const EXIT_SHARE = 0.5

/** A desktop with a mouse: the only screen of the popup. */
export const EXIT_MEDIA = '(hover: hover) and (pointer: fine)'

/** What decides a mouse exit toward the top. */
export interface ExitMoment {
    /** True on a desktop with a mouse (`EXIT_MEDIA`). */
    readonly desktop: boolean
    /** True after a signup or a dismissal, on this browser. */
    readonly closed: boolean
    /** The time of the last opening, when the browser remembers one. */
    readonly lastShown: number | undefined
    readonly now: number
    /** The time when the page started. */
    readonly startedAt: number
    /** The largest share of the page that the reader saw (`seenShare()`). */
    readonly seen: number
}

/** True when a mouse exit toward the top opens the popup. */
export function exitOpens(moment: ExitMoment): boolean {
    if (!moment.desktop || moment.closed) {
        return false
    }
    // A last opening in the future (a clock moved back) is over.
    const last = moment.lastShown
    if (last !== undefined && last <= moment.now && moment.now - last < EXIT_PAUSE_MS) {
        return false
    }
    return moment.seen >= EXIT_SHARE || moment.now - moment.startedAt >= EXIT_DWELL_MS
}

/** The share of the page that the bottom of the screen passed: all of it when the screen holds the page. */
export function seenShare(view: {
    readonly scrollTop: number
    readonly viewportHeight: number
    readonly pageHeight: number
}): number {
    if (view.pageHeight <= view.viewportHeight) {
        return 1
    }
    return Math.min(1, (view.scrollTop + view.viewportHeight) / view.pageHeight)
}

/** The time of the last opening of the popup, when the browser remembers one. */
function lastShownOf(storage: Storage | undefined): number | undefined {
    try {
        const time = Number.parseInt(storage?.getItem(EXIT_KEY) ?? '', 10)
        return Number.isFinite(time) ? time : undefined
    } catch {
        return undefined
    }
}

/** The controls of a box that take the focus, in their order. */
function focusablesOf(box: HTMLElement): HTMLElement[] {
    return [
        ...box.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input:not([disabled])'
        )
    ].filter((element) => element.closest('[hidden]') === null)
}

/** True when a modal dialog is open: the palette, the folders over the page, the popup. */
function modalOpen(page: Document): boolean {
    try {
        return [...page.querySelectorAll('dialog[open]')].some((dialog) => dialog.matches(':modal'))
    } catch {
        return false
    }
}

/** Starts the form of a place; after a success, the form leaves and its message takes the focus. */
function startPlace(
    box: HTMLElement,
    position: SignupPosition,
    window: Window,
    storage: Storage | undefined,
    options: StartOptions,
    signedUp: () => void
): void {
    const form = box.querySelector<HTMLFormElement>('[data-newsletter-form]')
    const message = box.querySelector<HTMLElement>('[data-newsletter-message]')
    if (form === null || message === null) {
        return
    }
    startSignupForm(
        { form, message },
        {
            position,
            window,
            storage,
            ...(options.fetcher === undefined ? {} : { fetcher: options.fetcher }),
            ended: (result) => {
                if (!succeeded(result)) return
                form.hidden = true
                message.tabIndex = -1
                message.focus({ preventScroll: true })
                signedUp()
            }
        }
    )
}

export interface StartOptions {
    /** The clock, in milliseconds since 1970. */
    readonly now?: () => number
    readonly fetcher?: typeof fetch
    /** Runs a read in the next frame: `requestAnimationFrame` by default. */
    readonly frame?: (read: (time: number) => void) => number
}

/** The selector of the box of a place of the home page: its `data-subscribe`. */
function boxOf(position: SignupPosition): string {
    return `[data-subscribe="${position}"]`
}

/**
 * Starts the subscribe block of the home page and its exit popup, when the
 * page has them: the forms of both, and the rules that open the popup.
 */
export function startBlockAndExitPopup(
    page: Document,
    window: Window,
    options: StartOptions = {}
): void {
    const now = options.now ?? ((): number => Date.now())
    const frame = options.frame ?? ((read): number => window.requestAnimationFrame(read))
    const storage = storageOf(window)
    // Stops the rules of the popup: set below, once they listen.
    let stop = (): void => undefined
    const signedUp = (): void => {
        stop()
    }
    const block = page.querySelector<HTMLElement>(boxOf(HOME_POSITION))
    if (block !== null) {
        startPlace(block, HOME_POSITION, window, storage, options, signedUp)
    }
    const dialog = page.querySelector<HTMLDialogElement>(`dialog${boxOf(EXIT_POSITION)}`)
    if (dialog === null) {
        return
    }
    startPlace(dialog, EXIT_POSITION, window, storage, options, signedUp)

    let opener: HTMLElement | undefined
    const busy = (): boolean => {
        const form = dialog.querySelector('form')
        return form !== null && isBusy(form)
    }
    const close = (): void => {
        // While its signup runs, the popup stays: the result shows in it.
        if (dialog.open && !busy()) dialog.close()
    }
    dialog.addEventListener('cancel', (event) => {
        if (busy()) event.preventDefault()
    })
    dialog.addEventListener('keydown', (event) => {
        // The keys stay in the popup: no palette and no key of the page under it.
        event.stopPropagation()
        if (event.key === 'Escape') {
            event.preventDefault()
            close()
            return
        }
        if (event.key !== 'Tab') return
        // The focus stays inside: past the last control to the first, and back.
        const controls = focusablesOf(dialog)
        const first = controls[0]
        const last = controls.at(-1)
        if (first === undefined || last === undefined) return
        if (event.shiftKey && page.activeElement === first) {
            event.preventDefault()
            last.focus()
        } else if (!event.shiftKey && page.activeElement === last) {
            event.preventDefault()
            first.focus()
        }
    })
    // The panel fills the dialog: a press and a click on the dialog itself
    // are on the backdrop. A drag from the panel that ends there is not.
    let fromBackdrop = false
    dialog.addEventListener('pointerdown', (event) => {
        fromBackdrop = event.target === dialog
    })
    dialog.addEventListener('click', (event) => {
        if (event.target === dialog && fromBackdrop) close()
        fromBackdrop = false
    })
    dialog.querySelector('[data-subscribe-close]')?.addEventListener('click', close)
    dialog.querySelector('[data-subscribe-dismiss]')?.addEventListener('click', () => {
        if (busy()) return
        if (storage !== undefined) remember(storage, 'dismissed')
        close()
    })
    // Every way out (also the back gesture of the browser) gives the focus back.
    dialog.addEventListener('close', () => {
        const back = opener
        opener = undefined
        if (back?.isConnected === true) back.focus({ preventScroll: true })
    })

    // Closed for good: the page listens to nothing more.
    if (storage !== undefined && isClosed(storage)) {
        return
    }
    const startedAt = now()
    let seen = 0
    let reading = false
    const read = (): void => {
        reading = false
        seen = Math.max(
            seen,
            seenShare({
                scrollTop: window.scrollY,
                viewportHeight: window.innerHeight,
                pageHeight: page.documentElement.scrollHeight
            })
        )
    }
    // One read of the layout a frame at most, not one at each scroll event.
    const onScroll = (): void => {
        if (reading) return
        reading = true
        frame(read)
    }

    const open = (): void => {
        stop()
        try {
            storage?.setItem(EXIT_KEY, String(now()))
        } catch {
            // A blocked storage: the popup still opens once on this page only.
        }
        const active = page.activeElement
        opener = active instanceof HTMLElement && active !== page.body ? active : undefined
        dialog.showModal()
        dialog.querySelector<HTMLInputElement>('input[type="email"]')?.focus()
    }

    // A move out of the page toward the top: no element to go to, at the top
    // edge. A touch screen gets no listener of the mouse at all (R95).
    const media = window.matchMedia(EXIT_MEDIA)
    const onExit = (event: MouseEvent): void => {
        if (event.relatedTarget !== null || event.clientY > 0) return
        // Not over another modal dialog, in a subscribe box, or during a signup.
        if (modalOpen(page)) return
        if (page.activeElement?.closest('[data-subscribe]') != null) return
        if ([...page.querySelectorAll('[data-subscribe] form')].some(isBusy)) return
        const opens = exitOpens({
            desktop: media.matches,
            closed: storage !== undefined && isClosed(storage),
            lastShown: lastShownOf(storage),
            now: now(),
            startedAt,
            seen
        })
        if (opens) open()
    }
    let listening = false
    const listen = (): void => {
        if (listening || !media.matches) return
        listening = true
        page.addEventListener('mouseout', onExit)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    listen()
    // A mouse that comes later (a tablet with a keyboard and a mouse).
    media.addEventListener('change', listen)
    stop = (): void => {
        window.removeEventListener('scroll', onScroll)
        page.removeEventListener('mouseout', onExit)
        media.removeEventListener('change', listen)
    }
}
