import { barStep, isClosed, remember, storageOf, type BarView } from './bar.ts'
import { BAR_POSITION, startSignupForm, succeeded } from './signup.ts'

// The script of the newsletter bar of a note page (NEWS-01, NEWS-04): a view
// over the rules of `bar.ts` and the signup form of `signup.ts`, which the
// forms of the home page share (issue 200). It is a module of the build (a
// file of the site, pinned with it); the markup has no inline handler and no
// inline style: the bar shows and hides with its `hidden` attribute; its
// message is a live region that is empty until a result. The browser test of
// issue 57 (`browser-note-page.spec.ts`) drives it.

/** How long the message of a signup stays before the bar closes, as today. */
const MESSAGE_TIME = 5_000

/** Starts the bar of a page, when the page has one. */
export function startNewsletterBar(page: Document, window: Window): void {
    const bar = page.querySelector<HTMLElement>('[data-newsletter]')
    const note = page.querySelector<HTMLElement>('[data-note-body]')
    const footer = page.querySelector<HTMLElement>('footer')
    if (bar === null || note === null || footer === null) {
        return
    }
    const form = bar.querySelector<HTMLFormElement>('[data-newsletter-form]')
    const message = bar.querySelector<HTMLElement>('[data-newsletter-message]')
    const dismiss = bar.querySelector<HTMLButtonElement>('[data-newsletter-dismiss]')
    if (form === null || message === null || dismiss === null) {
        return
    }
    const storage = storageOf(window)
    let closed = storage === undefined ? false : isClosed(storage)
    if (closed) {
        return
    }
    let reached = false
    // A signup that runs, and then its message, hold the bar until it closes.
    let holding = false
    let frame = 0
    // A hidden bar has no height: the last one that it had, else a guess.
    let barHeight = 120

    // While the bar shows, the browser keeps a focused element and the target
    // of a link above it (WCAG 2.4.11).
    const setShown = (shown: boolean): void => {
        bar.hidden = !shown
        const root = page.documentElement.style
        if (shown) {
            root.setProperty('scroll-padding-bottom', `${String(bar.offsetHeight)}px`)
        } else {
            root.removeProperty('scroll-padding-bottom')
        }
    }
    // After a dismissal or a signup, the focus goes back to the text of the note.
    const focusNote = (): void => {
        if (!note.hasAttribute('tabindex')) note.setAttribute('tabindex', '-1')
        note.focus({ preventScroll: true })
    }
    const viewOf = (): BarView => {
        const top = window.scrollY
        const noteBox = note.getBoundingClientRect()
        return {
            scrollTop: top,
            viewportHeight: window.innerHeight,
            noteTop: noteBox.top + top,
            noteHeight: noteBox.height,
            footerTop: footer.getBoundingClientRect().top + top,
            barHeight: bar.hidden ? barHeight : (barHeight = bar.offsetHeight)
        }
    }
    const update = (): void => {
        frame = 0
        const step = barStep(reached, viewOf(), {
            closed,
            focused: holding || bar.contains(page.activeElement)
        })
        reached = step.reached
        setShown(step.shown)
    }
    const schedule = (): void => {
        if (frame === 0) frame = window.requestAnimationFrame(update)
    }
    const close = (why: 'signed-up' | 'dismissed'): void => {
        closed = true
        holding = false
        if (storage !== undefined) remember(storage, why)
        setShown(false)
        window.removeEventListener('scroll', schedule)
        window.removeEventListener('resize', schedule)
    }
    const started = startSignupForm(
        { form, message },
        {
            position: BAR_POSITION,
            window,
            storage,
            started: () => {
                holding = true
            },
            ended: (result) => {
                if (!succeeded(result)) {
                    // The focus is back in the field, so the bar stays with its error.
                    holding = false
                    schedule()
                } else {
                    // Closed for good at once; the message stays a moment, as today.
                    holding = true
                    form.hidden = true
                    dismiss.hidden = true
                    focusNote()
                    window.setTimeout(() => {
                        close('signed-up')
                    }, MESSAGE_TIME)
                }
            }
        }
    )
    if (!started) {
        return
    }
    dismiss.addEventListener('click', () => {
        close('dismissed')
        focusNote()
    })
    bar.addEventListener('focusout', schedule)
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    update()
}
