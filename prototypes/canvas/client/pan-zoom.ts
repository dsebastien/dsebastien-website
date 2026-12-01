import { fit, moved, resized, viewBoxOf, zoomAt, type Frame, type Size, type View } from './view.ts'

// The zoom and the pan of a board (prototype of issue 82). The page loads
// this file at the first use of a button of the board (`loader.ts`). It
// changes one attribute, the `viewBox` of the picture, so the cards stay
// sharp at every scale, and it writes no `style` attribute.

/** How far a pointer moves before its press is a drag, in pixels. */
const DRAG_START = 4

/** One step of a zoom button or key. */
const ZOOM_STEP = 1.3

/** One step of an arrow key, in pixels of the screen. */
const KEY_STEP = 80

export type Action = 'in' | 'out' | 'fit' | 'full'

export interface LiveBoard {
    act(action: Action): void
}

function frameOf(picture: SVGSVGElement): Frame {
    const { x, y, width, height } = picture.viewBox.baseVal
    return { x, y, width, height }
}

/** Makes a board live: its box keeps its size, and the picture moves inside it. */
export function start(canvas: HTMLElement): LiveBoard | undefined {
    const board = canvas.querySelector<HTMLElement>('[data-canvas-board]')
    if (board === null) return undefined
    const box = board.querySelector<HTMLElement>('[data-canvas-view]')
    const picture = board.querySelector<SVGSVGElement>('[data-canvas-picture]')
    if (box === null || picture === null) return undefined
    const frame = frameOf(picture)
    // The box keeps the height that it has now, so the page does not move.
    box.style.height = `${String(Math.round(box.getBoundingClientRect().height))}px`
    board.classList.add('canvas-live')
    const sizeOf = (): Size => ({ width: box.clientWidth, height: box.clientHeight })
    let size = sizeOf()
    let view: View = fit(frame, size)
    const draw = (): void => {
        picture.setAttribute('viewBox', viewBoxOf(view, size))
    }
    const middle = (): { x: number; y: number } => ({ x: size.width / 2, y: size.height / 2 })
    const pointOf = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
        const rectangle = box.getBoundingClientRect()
        return { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top }
    }
    draw()

    new ResizeObserver(() => {
        const next = sizeOf()
        if (next.width === 0 || next.height === 0) return
        view = resized(view, size, next)
        size = next
        draw()
    }).observe(box)

    box.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault()
            const unit = event.deltaMode === 1 ? 16 : 1
            if (event.ctrlKey || event.metaKey) {
                // A pinch on a trackpad comes as a wheel with the control key.
                const step = Math.min(Math.abs(event.deltaY * unit), 40) / 200
                view = zoomAt(view, pointOf(event), Math.exp(-Math.sign(event.deltaY) * step))
            } else if (event.shiftKey && event.deltaX === 0) {
                view = moved(view, -event.deltaY * unit, 0)
            } else {
                view = moved(view, -event.deltaX * unit, -event.deltaY * unit)
            }
            draw()
        },
        { passive: false }
    )

    // One pointer drags the picture, two pointers zoom it.
    const pointers = new Map<number, { x: number; y: number }>()
    let dragging = false
    let travelled = 0
    box.addEventListener('pointerdown', (event) => {
        const target = event.target instanceof Element ? event.target : null
        if (target === null) return
        // A link and a field keep their press, and a press of the mouse on a card selects its text.
        if (target.closest('a, button, input, summary') !== null) return
        const onCard = target.closest('.canvas-card') !== null
        if (event.pointerType === 'mouse' && (event.button !== 0 || onCard)) return
        pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
        travelled = 0
        dragging = false
    })
    box.addEventListener('pointermove', (event) => {
        const last = pointers.get(event.pointerId)
        if (last === undefined) return
        const now = { x: event.clientX, y: event.clientY }
        if (pointers.size === 2) {
            const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1]
            if (other !== undefined) {
                const before = Math.hypot(last.x - other.x, last.y - other.y)
                const after = Math.hypot(now.x - other.x, now.y - other.y)
                const centre = pointOf({
                    clientX: (now.x + other.x) / 2,
                    clientY: (now.y + other.y) / 2
                })
                if (before > 0) view = zoomAt(view, centre, after / before)
                view = moved(view, (now.x - last.x) / 2, (now.y - last.y) / 2)
            }
        } else {
            travelled += Math.hypot(now.x - last.x, now.y - last.y)
            if (!dragging && travelled > DRAG_START) {
                dragging = true
                box.setPointerCapture(event.pointerId)
            }
            if (dragging) view = moved(view, now.x - last.x, now.y - last.y)
        }
        pointers.set(event.pointerId, now)
        draw()
    })
    const release = (event: PointerEvent): void => {
        pointers.delete(event.pointerId)
        if (pointers.size === 0) dragging = false
    }
    box.addEventListener('pointerup', release)
    box.addEventListener('pointercancel', release)

    box.addEventListener('keydown', (event) => {
        if (event.target !== box) return
        const moves: Record<string, [number, number]> = {
            ArrowLeft: [KEY_STEP, 0],
            ArrowRight: [-KEY_STEP, 0],
            ArrowUp: [0, KEY_STEP],
            ArrowDown: [0, -KEY_STEP]
        }
        const move = moves[event.key]
        if (move !== undefined) {
            view = moved(view, move[0], move[1])
        } else if (event.key === '+' || event.key === '=') {
            view = zoomAt(view, middle(), ZOOM_STEP)
        } else if (event.key === '-') {
            view = zoomAt(view, middle(), 1 / ZOOM_STEP)
        } else if (event.key === '0') {
            view = fit(frame, size)
        } else {
            return
        }
        event.preventDefault()
        draw()
    })

    // Out of the full screen, the box takes its height in the page again.
    const height = box.style.height
    document.addEventListener('fullscreenchange', () => {
        if (document.fullscreenElement !== canvas) box.style.height = height
    })

    return {
        act(action) {
            if (action === 'in') {
                view = zoomAt(view, middle(), ZOOM_STEP)
            } else if (action === 'out') {
                view = zoomAt(view, middle(), 1 / ZOOM_STEP)
            } else if (action === 'fit') {
                view = fit(frame, size)
            } else if (document.fullscreenElement === canvas) {
                void document.exitFullscreen()
            } else {
                // The box fills the screen; the observer of its size draws the view again.
                box.style.height = '100%'
                void canvas.requestFullscreen()
            }
            draw()
        }
    }
}
