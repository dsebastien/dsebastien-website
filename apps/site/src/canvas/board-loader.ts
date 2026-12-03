import { wheelZooms } from '../graph/transform.ts'
import type { BoardAction, LiveBoard } from './board.ts'
import { isBoardKey, namedCard } from './keys.ts'

// The script that a page with a board loads (issue 167, D28 point 6). It
// shows the bar of each board, gives the picture a place in the order of the
// keys, and loads the zoom and the pan (`board.ts`) at the first use of a
// board, never with the page (R57): when a pointer comes over it (on a
// screen with a hover; a screen with none gets no hover listener, R95), when
// it comes into view on a screen with no hover, when it takes the focus, or
// at the first wheel, press, touch, key or button. The events that come
// while the module loads are kept and given to it, so the first wheel and the
// first drag are not lost. Without a script the board is a static picture
// with no bar and no focus stop.

/** The module of the zoom and the pan. */
export type BoardModule = (figure: HTMLElement) => LiveBoard | undefined

/** What a button of the bar does. */
function actionOf(button: Element | null | undefined): BoardAction | undefined {
    if (button === null || button === undefined) return undefined
    if (button.hasAttribute('data-cv-fit')) return 'fit'
    if (button.hasAttribute('data-cv-fullscreen')) return 'full'
    const zoom = button.getAttribute('data-cv-zoom')
    return zoom === 'in' || zoom === 'out' ? zoom : undefined
}

/** The script of the pictures of a canvas (issue 170): it takes the button and its choices. */
export type PicturesModule = (figure: HTMLElement) => void

/** The boards that the script started: a second run starts only the boards that came since. */
const started = new WeakSet<Element>()

/**
 * Starts every board of a page that is not started yet. A board that enters
 * the page after the script ran (an embed that a script adds, issue 166)
 * stays a static picture until this runs again.
 */
export function startBoards(
    document: Document,
    load: () => Promise<BoardModule> = async () => (await import('./board.ts')).startBoard,
    pictures: () => Promise<PicturesModule> = async () => (await import('./export.ts')).startExport
): void {
    const window = document.defaultView
    if (window === null) return
    for (const figure of document.querySelectorAll<HTMLElement>('[data-cv-board]')) {
        if (started.has(figure)) continue
        started.add(figure)
        const picture = figure.querySelector<SVGSVGElement>('[data-cv-picture]')
        const controls = figure.querySelector<HTMLElement>('[data-cv-controls]')
        if (picture === null || controls === null) continue
        controls.hidden = false
        picture.setAttribute('tabindex', '0')
        const embed = figure.hasAttribute('data-cv-embed')
        let live: Promise<LiveBoard | undefined> | undefined
        const waiting: Event[] = []
        const early = new AbortController()
        const start = (): Promise<LiveBoard | undefined> => {
            live ??= load().then(
                (startBoard) => {
                    // From here on, the board has its own listeners.
                    early.abort()
                    const board = startBoard(figure)
                    for (const event of waiting.splice(0)) board?.handle(event)
                    return board
                },
                () => {
                    // A failed load (the network): the next use tries again.
                    live = undefined
                    return undefined
                }
            )
            return live
        }
        /** Keeps an event for the module. The page must not take the ones that are for the board. */
        const keep = (event: Event): void => {
            void start()
            if (event.type === 'wheel') {
                const wheel = event as WheelEvent
                const control = wheel.ctrlKey || wheel.metaKey
                // The first view is the whole canvas: only a turn that zooms in is for the board.
                const zooms = wheelZooms({
                    always: !embed,
                    focused: picture.contains(document.activeElement),
                    ctrl: control,
                    full: false
                })
                if (!zooms || (!control && wheel.deltaY >= 0)) return
                event.preventDefault()
            } else if (event.type === 'keydown') {
                if (!isBoardKey(event as KeyboardEvent, picture)) return
                event.preventDefault()
            } else if (event.type === 'touchstart' || event.type === 'touchmove') {
                if ((event as TouchEvent).touches.length < 2) return
                if (event.cancelable) event.preventDefault()
            }
            waiting.push(event)
        }
        const options = { signal: early.signal, passive: false }
        for (const type of ['wheel', 'pointerdown', 'touchstart', 'touchmove', 'keydown']) {
            picture.addEventListener(type, keep, options)
        }
        picture.addEventListener('focus', () => void start(), { signal: early.signal })
        controls.addEventListener(
            'click',
            (event) => {
                const action = actionOf((event.target as Element | null)?.closest('button'))
                if (action !== undefined) void start().then((board) => board?.act(action))
            },
            { signal: early.signal }
        )
        // The pictures of the canvas (issue 170): their script loads at the first press of their
        // button; when it fails to load, the line says so and the next press tries again.
        const opener = figure.querySelector('[data-cv-pictures]')
        let loading = false
        const press = (): void => {
            if (loading) return
            loading = true
            pictures().then(
                (startExport) => {
                    opener?.removeEventListener('click', press)
                    startExport(figure)
                    // The picture is the canvas, not a state of the page (issue 176): from
                    // here on, only the script of the pictures writes the line, first when a
                    // picture starts and then when it ends. For that time the board is marked
                    // and told, and the module of the board shows it with no selection.
                    const line = figure.querySelector('[data-cv-status]')
                    let making: string | undefined
                    if (line === null) return
                    new window.MutationObserver(() => {
                        making ??= line.textContent
                        picture.toggleAttribute('data-cv-plain', line.textContent === making)
                        picture.dispatchEvent(new window.Event('cv-plain'))
                    }).observe(line, { childList: true })
                },
                () => {
                    loading = false
                    const line = figure.querySelector('[data-cv-status]')
                    if (line) line.textContent = 'The picture could not be made. Try again.'
                }
            )
        }
        opener?.addEventListener('click', press)
        // An address that names a card of the board (issue 177) is a use of the board.
        if (namedCard(picture, window.location.hash)) void start()
        // A screen with no hover gets no hover listener (R95): there a finger
        // gives no sign before it touches, so the module loads when the board
        // comes into view, and the first pinch finds it ready.
        if (window.matchMedia('(any-hover: hover)').matches) {
            picture.addEventListener('pointerenter', () => void start(), { signal: early.signal })
        } else {
            const seen = new window.IntersectionObserver((entries) => {
                if (!entries.some((entry) => entry.isIntersecting)) return
                seen.disconnect()
                void start()
            })
            seen.observe(picture)
        }
    }
}
