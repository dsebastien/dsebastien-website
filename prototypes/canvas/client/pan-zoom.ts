import {
    canZoom,
    DRAG_START,
    fingersMove,
    fit,
    kept,
    limitsOf,
    moved,
    resized,
    viewBoxOf,
    wheelFactor,
    wheelZooms,
    zoomAt,
    type Form,
    type Frame,
    type Point,
    type Size,
    type View
} from './view.ts'

// The zoom and the pan of a board (prototype of issue 82, decision D28). The
// page loads this file when a pointer first comes over a board, or at the
// first wheel, press, touch or key on it (`loader.ts`), and gives it that
// first event again. It changes one attribute, the `viewBox` of the picture,
// so the cards stay sharp at every scale, and it writes no `style` attribute.
//
// - A drag moves the board, also when it starts on a card or on a link; a
//   press that does not move stays a click, so a link of a card still opens.
// - The wheel zooms at the place of the pointer: always on the page of a
//   canvas; in a note only with the focus, the control key or the full
//   screen. At an end of the range the wheel scrolls the page.
// - Two fingers move and zoom the board, one finger scrolls the page (in the
//   full screen it moves the board).
// - With the focus: the arrows move, `+` and `-` zoom, `0` shows the whole canvas.

/** One step of a zoom button or key. */
const ZOOM_STEP = 1.5

/** One step of an arrow key, in pixels of the screen. */
const KEY_STEP = 80

/** The keys that a board with the focus takes. */
export const BOARD_KEYS: ReadonlySet<string> = new Set([
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    '+',
    '=',
    '-',
    '0'
])

export type Action = 'in' | 'out' | 'fit' | 'full'

export interface LiveBoard {
    act(action: Action): void
    /** Takes an event that came before this file was loaded. */
    handle(event: Event): void
}

function frameOf(picture: SVGSVGElement): Frame {
    const { x, y, width, height } = picture.viewBox.baseVal
    return { x, y, width, height }
}

/** Makes a board live: its box keeps its size, and the picture moves inside it. */
export function start(canvas: HTMLElement): LiveBoard | undefined {
    const board = canvas.querySelector<HTMLElement>('[data-canvas-board]')
    const box = canvas.querySelector<HTMLElement>('[data-canvas-view]')
    const picture = canvas.querySelector<SVGSVGElement>('[data-canvas-picture]')
    if (board === null || box === null || picture === null) return undefined
    const form: Form = canvas.classList.contains('canvas-embed') ? 'embed' : 'page'
    const frame = frameOf(picture)
    // The box keeps the height that it has now, so the page does not move.
    const height = `${String(Math.round(box.getBoundingClientRect().height))}px`
    box.style.height = height
    board.classList.add('canvas-live')
    const sizeOf = (): Size => ({ width: box.clientWidth, height: box.clientHeight })
    let size = sizeOf()
    let limits = limitsOf(frame, size)
    let view: View = fit(frame, size)
    const show = (next: View): void => {
        view = kept(next, frame, size)
        picture.setAttribute('viewBox', viewBoxOf(view, size))
    }
    const middle = (): Point => ({ x: size.width / 2, y: size.height / 2 })
    const pointOf = (place: { clientX: number; clientY: number }): Point => {
        const rectangle = box.getBoundingClientRect()
        return { x: place.clientX - rectangle.left, y: place.clientY - rectangle.top }
    }
    const fullScreen = (): boolean => document.fullscreenElement === canvas
    show(view)

    new ResizeObserver(() => {
        const next = sizeOf()
        if (next.width === 0 || next.height === 0) return
        // The view that showed the whole canvas shows it whole in the new box too.
        const whole = view.scale <= limits.minimum
        const from = size
        size = next
        limits = limitsOf(frame, size)
        show(whole ? fit(frame, size) : resized(view, from, size))
    }).observe(box)

    const onWheel = (event: WheelEvent): void => {
        const control = event.ctrlKey || event.metaKey
        if (
            !wheelZooms({
                form,
                focused: document.activeElement === box,
                fullScreen: fullScreen(),
                control
            })
        ) {
            return
        }
        const factor = wheelFactor(event.deltaY, event.deltaMode, control)
        if (!canZoom(view, factor, limits)) {
            // The end of the range: the page scrolls. In the full screen no page is left.
            if (fullScreen() || control) event.preventDefault()
            return
        }
        event.preventDefault()
        show(zoomAt(view, pointOf(event), factor, limits))
    }
    box.addEventListener('wheel', onWheel, { passive: false })

    // A mouse or a pen: a press that moves is a drag, wherever it starts.
    let pressed: { id: number; x: number; y: number; travelled: number } | undefined
    let dragging = false
    /** True after a drag, until the next press: the click that ends a drag opens nothing. */
    let dragged = false
    const release = (): void => {
        pressed = undefined
        if (dragging) {
            dragging = false
            dragged = true
            board.classList.remove('canvas-dragging')
        }
    }
    box.addEventListener(
        'click',
        (event) => {
            if (!dragged) return
            dragged = false
            event.preventDefault()
            event.stopPropagation()
        },
        true
    )
    const onPointerDown = (event: PointerEvent): void => {
        if (event.pointerType === 'touch' || event.button !== 0) return
        const target = event.target instanceof Element ? event.target : null
        // A field of a card (a check box) keeps its press.
        if (
            target !== null &&
            target.closest('button, input, select, textarea, summary') !== null
        ) {
            return
        }
        dragged = false
        pressed = { id: event.pointerId, x: event.clientX, y: event.clientY, travelled: 0 }
    }
    box.addEventListener('pointerdown', onPointerDown)
    box.addEventListener('pointermove', (event) => {
        if (pressed?.id !== event.pointerId) return
        if (event.buttons === 0) {
            // The button went up while this file was loading, or outside the window.
            release()
            return
        }
        const dx = event.clientX - pressed.x
        const dy = event.clientY - pressed.y
        pressed = {
            id: pressed.id,
            x: event.clientX,
            y: event.clientY,
            travelled: pressed.travelled + Math.hypot(dx, dy)
        }
        if (!dragging && pressed.travelled > DRAG_START) {
            dragging = true
            board.classList.add('canvas-dragging')
            // The box keeps the pointer: the release is then no click on a link of a card.
            box.setPointerCapture(event.pointerId)
            getSelection()?.removeAllRanges()
        }
        if (dragging) show(moved(view, dx, dy))
    })
    box.addEventListener('pointerup', release)
    box.addEventListener('pointercancel', release)
    // The browser must not start its own drag of a link or of an image.
    box.addEventListener('dragstart', (event) => {
        event.preventDefault()
    })

    // Fingers: two move and zoom the board, one scrolls the page.
    let fingers = new Map<number, Point>()
    const placesOf = (event: TouchEvent): Map<number, Point> =>
        new Map(
            [...event.touches].map((touch) => [
                touch.identifier,
                { x: touch.clientX, y: touch.clientY }
            ])
        )
    const onTouchStart = (event: TouchEvent): void => {
        fingers = placesOf(event)
        if (fingersMove(fingers.size, fullScreen()) === 'board' && event.cancelable) {
            event.preventDefault()
        }
    }
    box.addEventListener('touchstart', onTouchStart, { passive: false })
    const onTouchMove = (event: TouchEvent): void => {
        const now = placesOf(event)
        if (fingersMove(now.size, fullScreen()) === 'page') {
            fingers = now
            return
        }
        if (event.cancelable) event.preventDefault()
        const moves = [...now].flatMap(([id, place]) => {
            const before = fingers.get(id)
            return before === undefined ? [] : [{ before, place }]
        })
        const [one, two] = moves
        if (one !== undefined && two !== undefined) {
            const centreBefore = {
                clientX: (one.before.x + two.before.x) / 2,
                clientY: (one.before.y + two.before.y) / 2
            }
            const centre = {
                clientX: (one.place.x + two.place.x) / 2,
                clientY: (one.place.y + two.place.y) / 2
            }
            const spanBefore = Math.hypot(one.before.x - two.before.x, one.before.y - two.before.y)
            const span = Math.hypot(one.place.x - two.place.x, one.place.y - two.place.y)
            const zoomed =
                spanBefore > 0
                    ? zoomAt(view, pointOf(centreBefore), span / spanBefore, limits)
                    : view
            show(
                moved(
                    zoomed,
                    centre.clientX - centreBefore.clientX,
                    centre.clientY - centreBefore.clientY
                )
            )
        } else if (one !== undefined) {
            show(moved(view, one.place.x - one.before.x, one.place.y - one.before.y))
        }
        fingers = now
    }
    box.addEventListener('touchmove', onTouchMove, { passive: false })
    const onTouchEnd = (event: TouchEvent): void => {
        fingers = placesOf(event)
    }
    box.addEventListener('touchend', onTouchEnd)
    box.addEventListener('touchcancel', onTouchEnd)

    const onKey = (event: KeyboardEvent): void => {
        if (event.target !== box || !BOARD_KEYS.has(event.key)) return
        if (event.ctrlKey || event.metaKey || event.altKey) return
        const moves: Record<string, [number, number]> = {
            ArrowLeft: [KEY_STEP, 0],
            ArrowRight: [-KEY_STEP, 0],
            ArrowUp: [0, KEY_STEP],
            ArrowDown: [0, -KEY_STEP]
        }
        const move = moves[event.key]
        if (move !== undefined) {
            show(moved(view, move[0], move[1]))
        } else if (event.key === '0') {
            show(fit(frame, size))
        } else {
            show(zoomAt(view, middle(), event.key === '-' ? 1 / ZOOM_STEP : ZOOM_STEP, limits))
        }
        event.preventDefault()
    }
    box.addEventListener('keydown', onKey)

    // Out of the full screen, the box takes its height in the page again.
    document.addEventListener('fullscreenchange', () => {
        if (!fullScreen()) box.style.height = height
    })

    return {
        act(action) {
            if (action === 'in') {
                show(zoomAt(view, middle(), ZOOM_STEP, limits))
            } else if (action === 'out') {
                show(zoomAt(view, middle(), 1 / ZOOM_STEP, limits))
            } else if (action === 'fit') {
                show(fit(frame, size))
            } else if (fullScreen()) {
                void document.exitFullscreen()
            } else {
                // The box fills the screen; the observer of its size draws the view again.
                box.style.height = '100%'
                void canvas.requestFullscreen()
            }
        },
        handle(event) {
            if (event instanceof WheelEvent) onWheel(event)
            else if (event instanceof PointerEvent) onPointerDown(event)
            else if (event instanceof KeyboardEvent) onKey(event)
            else if (typeof TouchEvent !== 'undefined' && event instanceof TouchEvent) {
                if (event.type === 'touchmove') onTouchMove(event)
                else onTouchStart(event)
            }
        }
    }
}
