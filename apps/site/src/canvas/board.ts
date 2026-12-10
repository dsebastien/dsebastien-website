import { startFullScreen } from '../graph/full-screen.ts'
import {
    PAN_STEP,
    resized,
    wheelFactor,
    wheelZooms,
    ZOOM_STEP,
    type Transform
} from '../graph/transform.ts'
import { isBoardKey, namedCard } from './keys.ts'
import { startLight } from './lit.ts'
import {
    canZoom,
    DRAG_START,
    fingersMove,
    fitOf,
    flownTo,
    HINT,
    HINT_MS,
    keptOf,
    limitsOf,
    movedBy,
    NEAR,
    viewBoxOf,
    zoomedAt,
    type Box,
    type CanvasFrame,
    type Point
} from './view.ts'

// The zoom and the pan of a board (issue 167, D15, D28), by the rules of the
// graphs of the site (R115, R122). The script of the page (`board-loader.ts`)
// imports this module at the first use of a board, and gives it the events
// that came while it loaded. It changes one attribute, the `viewBox` of the
// picture: the cards stay sharp at every scale, and no `style` attribute is
// written (the policy of the pages refuses one).
//
// - The wheel zooms at the place of the pointer: always on the page of a
//   canvas; on a board in a note (an embed, `data-cv-embed`) only when the
//   board has the focus, the control key is held or the board fills the
//   screen (`wheelZooms()` of the graphs). At an end of the range the wheel
//   scrolls the page.
// - A drag moves the board, also from a card or a link; a press that moves
//   less than `DRAG_START` stays a click, and the click that ends a drag
//   opens nothing. The text of a card on the board cannot be selected.
// - Two fingers move and zoom the board, one finger scrolls the page; in the
//   full screen one finger moves the board.
// - With the focus: the arrow keys move, `+` and `-` zoom, `0` shows the
//   whole canvas. The buttons zoom, show the whole canvas and go full screen
//   (`graph/full-screen.ts`).
// The view changes at once, with no motion, for every reader.

/** What the buttons of a board do. */
export type BoardAction = 'in' | 'out' | 'fit' | 'full'

/** A board that moves. */
export interface LiveBoard {
    act(action: BoardAction): void
    /** Takes an event that came before the module was loaded. */
    handle(event: Event): void
}

/** Makes a board move. `figure` is the element `[data-cv-board]` of the page. */
export function startBoard(figure: HTMLElement): LiveBoard | undefined {
    const document = figure.ownerDocument
    const window = document.defaultView
    const picture = figure.querySelector<SVGSVGElement>('[data-cv-picture]')
    const full = figure.querySelector<HTMLElement>('[data-cv-full]')
    if (window === null || picture === null || full === null) return undefined
    const always = !figure.hasAttribute('data-cv-embed')
    const base = picture.viewBox.baseVal
    const frame: CanvasFrame = { x: base.x, y: base.y, width: base.width, height: base.height }
    const fullButton = figure.querySelector<HTMLElement>('[data-cv-fullscreen]')
    // Out of the full screen (its button, Escape), the focus goes back to the
    // button that opened it, so the keyboard goes on from where it was.
    let wasFull = false
    const screen = startFullScreen(full, fullButton, (active) => {
        if (wasFull && !active) fullButton?.focus({ preventScroll: true })
        wasFull = active
    })

    /**
     * The size of the picture. Out of the full screen its height follows its
     * width with the shape of the canvas, as the static board, so a view
     * never changes the height of the page.
     */
    const measure = (): Box => {
        const { width, height } = picture.getBoundingClientRect()
        return screen.active
            ? { width, height }
            : { width, height: (width * frame.height) / frame.width }
    }
    let box = measure()
    let view: Transform = fitOf(frame, box)
    // Far, a card shows its title; near, its text (D22). The focus in the
    // text of a card that goes stays on its card. The static board is far:
    // a first view from far changes nothing.
    let near = false
    const distance = (): void => {
        const now = view.scale >= NEAR
        if (now === near) return
        near = now
        document.activeElement?.closest<SVGElement>('[data-cv-card]')?.focus()
        for (const part of picture.querySelectorAll('[data-cv-near],[data-cv-far]')) {
            part.setAttribute(
                'display',
                part.hasAttribute('data-cv-near') === now ? 'inline' : 'none'
            )
        }
    }
    distance()
    const show = (next: Transform): void => {
        if (box.width <= 0 || box.height <= 0) return
        view = keptOf(next, frame, box)
        picture.setAttribute('viewBox', viewBoxOf(view, box))
        distance()
    }
    // A card is a stop of the keys: Enter, or a click, flies to it (D22).
    const flight = (card: Element): Transform => {
        // The line of the card, never a box of a diagram in its HTML.
        const rect = card.querySelector(':scope > rect')
        const [x = 0, y = 0, width = 1, height = 1] = ['x', 'y', 'width', 'height'].map((name) =>
            Number(rect?.getAttribute(name))
        )
        return flownTo({ x, y, width, height }, frame, box)
    }
    const fly = (card: Element): void => {
        show(flight(card))
    }
    // The card that the address of the page names (issue 177): the board opens on it, also
    // when it shows only later (a phone opens on the list).
    const named = namedCard(picture, window.location.hash)
    for (const card of picture.querySelectorAll('[data-cv-card]'))
        card.setAttribute('tabindex', '0')
    // The line of a card with the focus of the keys is 4 px wide at every
    // scale: WebKit draws no focus ring around an element of an SVG.
    for (const type of ['focusin', 'focusout']) {
        picture.addEventListener(type, (event) => {
            const target = event.target as Element
            if (!target.matches('[data-cv-card]')) return
            const line = target.querySelector(':scope > rect')
            const on = type === 'focusin' && target.matches(':focus-visible')
            line?.setAttribute('stroke-width', on ? '4' : '2')
            line?.setAttribute('vector-effect', on ? 'non-scaling-stroke' : 'none')
        })
    }
    picture.addEventListener('click', (event) => {
        // A click that a capture of the pointer gave to the picture (Firefox,
        // after a drag that ended outside it) is on what lies under it.
        const target =
            event.target === picture
                ? (document.elementFromPoint(event.clientX, event.clientY) ?? picture)
                : (event.target as Element)
        const card = target.closest('[data-cv-card]')
        if (card !== null && target.closest('a,button,input,select,audio,video') === null) fly(card)
    })
    const limits = () => limitsOf(frame, box)
    const middle = (): Point => ({ x: box.width / 2, y: box.height / 2 })
    const pointOf = (place: { clientX: number; clientY: number }): Point => {
        const rectangle = picture.getBoundingClientRect()
        return { x: place.clientX - rectangle.left, y: place.clientY - rectangle.top }
    }
    const zoom = (factor: number, at: Point = middle()): void => {
        show(zoomedAt(view, at, factor, frame, box))
    }

    // A change of the size of the picture (a full screen, a turn of a phone)
    // keeps the zoom against the whole canvas and the point in the middle (R122).
    new window.ResizeObserver(() => {
        const next = measure()
        if (next.width <= 0 || next.height <= 0) return
        if (next.width === box.width && next.height === box.height) return
        const whole = view.scale <= limits().minimum
        const before = { ...box, fit: fitOf(frame, box).scale }
        box = next
        show(
            before.width <= 0 && named
                ? flight(named)
                : whole || before.width <= 0
                  ? fitOf(frame, box)
                  : resized(view, before, { ...box, fit: fitOf(frame, box).scale })
        )
    }).observe(picture)
    if (named) fly(named)

    const onWheel = (event: WheelEvent): void => {
        const control = event.ctrlKey || event.metaKey
        const zooms = wheelZooms({
            always,
            focused: picture.contains(document.activeElement),
            ctrl: control,
            full: screen.active
        })
        if (!zooms) return
        const factor = wheelFactor(event.deltaY, event.deltaMode)
        if (!canZoom(view, factor, limits())) {
            // At an end of the range the page scrolls; in the full screen no page is left,
            // and the control key would zoom the whole page.
            if (screen.active || control) event.preventDefault()
            return
        }
        event.preventDefault()
        zoom(factor, pointOf(event))
    }
    picture.addEventListener('wheel', onWheel, { passive: false })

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
        }
    }
    picture.addEventListener(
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
        dragged = false
        if (event.pointerType === 'touch' || event.button !== 0) return
        // The press gives the board the focus, so the keys and the wheel are for it.
        if (!picture.contains(document.activeElement)) picture.focus({ preventScroll: true })
        pressed = { id: event.pointerId, x: event.clientX, y: event.clientY, travelled: 0 }
    }
    picture.addEventListener('pointerdown', onPointerDown)
    picture.addEventListener('pointermove', (event) => {
        if (pressed?.id !== event.pointerId) return
        if (event.buttons === 0) {
            // The button went up while the module loaded, or outside the window.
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
        if (!dragging && pressed.travelled >= DRAG_START) {
            dragging = true
            // The board keeps the pointer: the release is then no click on a link of a card.
            picture.setPointerCapture(event.pointerId)
        }
        if (dragging) show(movedBy(view, dx, dy))
    })
    picture.addEventListener('pointerup', release)
    picture.addEventListener('pointercancel', release)
    // The drag has the mouse: no selection of text, no drag of a link or an image by the browser.
    picture.addEventListener('selectstart', (event) => {
        event.preventDefault()
    })
    picture.addEventListener('dragstart', (event) => {
        event.preventDefault()
    })

    // Fingers: two move and zoom the board, one scrolls the page (in the full screen, the board).
    let fingers = new Map<number, Point>()
    let travelled = 0
    // After a drag of one finger that scrolls the page, a line over the board says how to
    // move it, then empties (issue 189); two fingers empty it at once.
    const hint = figure.querySelector('[data-cv-hint]')
    let hintTimer = 0
    /** Where the finger of the gesture touched the screen. */
    let from: Point | undefined
    const say = (text: string): void => {
        if (hint === null || hint.textContent === text) return
        hint.textContent = text
        window.clearTimeout(hintTimer)
        if (text !== '') hintTimer = window.setTimeout(say, HINT_MS, '')
    }
    const placesOf = (event: TouchEvent): Map<number, Point> =>
        new Map([...event.touches].map((touch) => [touch.identifier, pointOf(touch)]))
    const onTouchStart = (event: TouchEvent): void => {
        fingers = placesOf(event)
        travelled = 0
        const first = event.touches[0]
        from = first === undefined ? undefined : { x: first.clientX, y: first.clientY }
        // One finger in the full screen keeps its tap: only its move is for the board.
        if (fingers.size >= 2) {
            say('')
            if (event.cancelable) event.preventDefault()
        }
    }
    const onTouchMove = (event: TouchEvent): void => {
        const now = placesOf(event)
        if (fingersMove(now.size, screen.active) === 'page') {
            // On the screen, not on the picture, which the scroll moves with the finger.
            const finger = event.touches[0]
            if (
                now.size === 1 &&
                from !== undefined &&
                finger !== undefined &&
                Math.hypot(finger.clientX - from.x, finger.clientY - from.y) >= DRAG_START
            ) {
                say(HINT)
            }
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
            const before = {
                x: (one.before.x + two.before.x) / 2,
                y: (one.before.y + two.before.y) / 2
            }
            const after = { x: (one.place.x + two.place.x) / 2, y: (one.place.y + two.place.y) / 2 }
            const spanBefore = Math.hypot(one.before.x - two.before.x, one.before.y - two.before.y)
            const span = Math.hypot(one.place.x - two.place.x, one.place.y - two.place.y)
            const zoomed =
                spanBefore > 0 ? zoomedAt(view, before, span / spanBefore, frame, box) : view
            show(movedBy(zoomed, after.x - before.x, after.y - before.y))
        } else if (one !== undefined) {
            const dx = one.place.x - one.before.x
            const dy = one.place.y - one.before.y
            travelled += Math.hypot(dx, dy)
            if (travelled >= DRAG_START) dragged = true
            show(movedBy(view, dx, dy))
        }
        fingers = now
    }
    const onTouchEnd = (event: TouchEvent): void => {
        fingers = placesOf(event)
    }
    picture.addEventListener('touchstart', onTouchStart, { passive: false })
    picture.addEventListener('touchmove', onTouchMove, { passive: false })
    picture.addEventListener('touchend', onTouchEnd)
    picture.addEventListener('touchcancel', onTouchEnd)

    const onKey = (event: KeyboardEvent): void => {
        if (!isBoardKey(event, picture)) return
        const moves: Partial<Record<string, [number, number]>> = {
            ArrowLeft: [PAN_STEP, 0],
            ArrowRight: [-PAN_STEP, 0],
            ArrowUp: [0, PAN_STEP],
            ArrowDown: [0, -PAN_STEP]
        }
        const move = moves[event.key]
        if (event.key === 'Escape' && screen.active) return
        if (move !== undefined) show(movedBy(view, move[0], move[1]))
        else if (event.key === 'Enter') {
            if (event.target !== picture) fly(event.target as Element)
        } else if (event.key === '0' || event.key === 'Escape') show(fitOf(frame, box))
        else zoom(event.key === '-' ? 1 / ZOOM_STEP : ZOOM_STEP)
        event.preventDefault()
    }
    picture.addEventListener('keydown', onKey)
    // The lit neighborhood of a card (issue 176), after the keys of the board: it reads
    // what they did with an Escape.
    startLight(picture, named)

    const board: LiveBoard = {
        act(action) {
            if (action === 'in') zoom(ZOOM_STEP)
            else if (action === 'out') zoom(1 / ZOOM_STEP)
            else if (action === 'fit') show(fitOf(frame, box))
            else screen.toggle()
        },
        handle(event) {
            if (event.type === 'wheel') onWheel(event as WheelEvent)
            else if (event.type === 'pointerdown') onPointerDown(event as PointerEvent)
            else if (event.type === 'keydown') onKey(event as KeyboardEvent)
            else if (event.type === 'touchstart') onTouchStart(event as TouchEvent)
            else if (event.type === 'touchmove') onTouchMove(event as TouchEvent)
        }
    }
    for (const [selector, action] of [
        ['[data-cv-zoom="in"]', 'in'],
        ['[data-cv-zoom="out"]', 'out'],
        ['[data-cv-fit]', 'fit']
    ] as const) {
        figure.querySelector(selector)?.addEventListener('click', () => {
            board.act(action)
        })
    }
    figure.setAttribute('data-cv-live', '')
    return board
}
