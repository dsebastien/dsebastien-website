import type * as Pictures from './export.ts'
import type * as PanZoom from './pan-zoom.ts'
import type { Action, LiveBoard } from './pan-zoom.ts'

// The script that a page with a canvas loads (prototype of issue 82,
// decision D28). It shows the buttons of each canvas, and loads the zoom and
// the pan (`pan-zoom.ts`) at the first use of a board: when a pointer comes
// over it (on a screen with a hover) or when it comes into view (on a screen
// with none), at the first wheel, press, touch or key on it, or at a press of
// a button. The events that come while that file
// loads are kept and given to it, so the first wheel and the first drag are
// not lost. Without this script, the page is the static board and the list.

const ACTIONS: ReadonlySet<string> = new Set(['in', 'out', 'fit', 'full'])

/** The keys that a board with the focus takes (`BOARD_KEYS` of `pan-zoom.ts`). */
const KEYS: ReadonlySet<string> = new Set([
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    '+',
    '=',
    '-',
    '0'
])

function isAction(value: string | undefined): value is Action {
    return value !== undefined && ACTIONS.has(value)
}

for (const canvas of document.querySelectorAll<HTMLElement>('[data-canvas]')) {
    const box = canvas.querySelector<HTMLElement>('[data-canvas-view]')
    if (box === null) continue
    const embed = canvas.classList.contains('canvas-embed')
    // The style sheet gives a board of a page with a script its cursor and its touch rules.
    canvas.classList.add('canvas-ready')
    const hint = canvas.querySelector<HTMLElement>('[data-canvas-hint]')
    if (hint !== null && matchMedia('(any-pointer: fine)').matches) hint.hidden = false

    let live: Promise<LiveBoard | undefined> | undefined
    const waiting: Event[] = []
    const early = new AbortController()
    const load = (): Promise<LiveBoard | undefined> => {
        // The address is computed, so the bundler keeps the file apart.
        live ??= (
            import(new URL('pan-zoom.js', import.meta.url).href) as Promise<typeof PanZoom>
        ).then((module) => {
            const started = module.start(canvas)
            // From here on, the board has its own listeners.
            early.abort()
            for (const event of waiting) started?.handle(event)
            return started
        })
        return live
    }
    /** Keeps an event for the file that loads. The page must not take the ones that are for the board. */
    const keep = (event: Event): void => {
        void load()
        if (event instanceof WheelEvent) {
            const control = event.ctrlKey || event.metaKey
            const focused = document.activeElement === box
            // The first view is the whole canvas: only a turn that zooms in is for the board.
            const zooms = control || ((!embed || focused) && event.deltaY < 0)
            if (!zooms) return
            event.preventDefault()
        } else if (event instanceof KeyboardEvent) {
            if (event.target !== box || !KEYS.has(event.key)) return
            event.preventDefault()
        } else if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) {
            if (event.touches.length < 2) return
            if (event.cancelable) event.preventDefault()
        }
        waiting.push(event)
    }
    const options = { signal: early.signal, passive: false }
    box.addEventListener('wheel', keep, options)
    box.addEventListener('pointerdown', keep, options)
    box.addEventListener('touchstart', keep, options)
    box.addEventListener('keydown', keep, options)
    box.addEventListener('focus', () => void load(), { signal: early.signal })
    box.addEventListener('touchmove', keep, options)
    // No hover listener on a screen with no hover (the mobile rules of the site):
    // there, a finger gives no sign before it touches, so the file loads when
    // the board comes into view, and the first pinch finds it ready.
    if (matchMedia('(hover: hover)').matches) {
        box.addEventListener('pointerenter', () => void load(), { signal: early.signal })
    } else {
        const seen = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
                seen.disconnect()
                void load()
            }
        })
        seen.observe(box)
    }

    // The pictures of the canvas (D29): their file loads when the menu opens,
    // so a press on a choice finds it ready and the browser still knows the press.
    const menu = canvas.querySelector<HTMLDetailsElement>('[data-canvas-export-menu]')
    const message = canvas.querySelector<HTMLElement>('[data-canvas-message]')
    if (menu !== null && message !== null) {
        let pictures: Promise<typeof Pictures> | undefined
        const loadPictures = (): Promise<typeof Pictures> =>
            (pictures ??= import(new URL('export.js', import.meta.url).href) as Promise<
                typeof Pictures
            >)
        menu.addEventListener('toggle', () => {
            if (menu.open) void loadPictures()
        })
        menu.addEventListener('click', (event) => {
            const button =
                event.target instanceof Element
                    ? event.target.closest<HTMLElement>('[data-canvas-export]')
                    : null
            const [way, format] = (button?.dataset['canvasExport'] ?? '').split('-')
            if ((way !== 'copy' && way !== 'download') || (format !== 'png' && format !== 'svg')) {
                return
            }
            message.textContent = 'Making the picture…'
            void loadPictures()
                .then((module) => module.exportCanvas(canvas, way, format))
                .catch(() => 'The picture could not be made.')
                .then((text) => {
                    message.textContent = text
                    menu.open = false
                })
        })
    }

    const controls = canvas.querySelector<HTMLElement>('[data-canvas-controls]')
    if (controls !== null) {
        controls.hidden = false
        controls.addEventListener('click', (event) => {
            const button =
                event.target instanceof Element
                    ? event.target.closest<HTMLElement>('[data-canvas-action]')
                    : null
            const action = button?.dataset['canvasAction']
            if (isAction(action)) void load().then((started) => started?.act(action))
        })
    }
}
